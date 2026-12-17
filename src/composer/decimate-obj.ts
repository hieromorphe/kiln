import {
  BufferGeometry,
  Float32BufferAttribute,
  Group,
  Mesh,
  MeshStandardMaterial,
  Uint32BufferAttribute,
  type Object3D,
} from "three";
import { hostLimits, UserError, formatBytes, formatCount } from "./format.ts";
import { isMesh } from "./materials.ts";
import { resolveAnchor, type Anchor } from "./rebase.ts";
import type { DecimateChoice, ProgressUpdate } from "./types.ts";

const OUTLIER_METERS = 200_000;
const UV_CELL = 1 / 256;

export function decimateTargetFor(choice: DecimateChoice, bytes: number): number | null {
  if (choice === "off") return null;
  if (choice === "auto") return bytes > hostLimits().maxObj ? 1_000_000 : null;
  const target = Number(choice);
  return Number.isFinite(target) && target > 0 ? target : null;
}

export async function decimateObjFile(
  file: File,
  targetTriangles: number,
  onProgress: (progress: ProgressUpdate) => void,
  preserve = false,
): Promise<{ object: Group; triangles: number; sourceTriangles: number; notes: string[] }> {
  onProgress({
    title: "Measuring the scan…",
    detail: `${file.name} · thinning while reading so the full OBJ never sits in memory`,
    progress: 0.08,
  });
  const survey = await surveyObj(file, (ratio) => {
    onProgress({
      title: "Measuring the scan…",
      detail: `${file.name} · ${Math.round(ratio * 100)}%`,
      progress: 0.08 + ratio * 0.22,
    });
  });
  if (survey.vertexCount <= 0 || survey.faceCount <= 0) {
    if (survey.vertexCount > 0) {
      throw new UserError(
        `${file.name} has about ${formatCount(survey.vertexCount)} vertices and no faces. It is a point list, not a mesh. Export the triangles from the scanner.`,
      );
    }
    throw new UserError(`${file.name} did not contain any triangles. It may be empty, or not a text OBJ.`);
  }
  if (survey.vertexCount > hostLimits().maxVerts) {
    throw new UserError(
      `${file.name} has about ${formatCount(survey.vertexCount)} vertices. That is too dense to thin here. Decimate it in the scanner, or use a lighter OBJ.`,
    );
  }

  const { shift, notes } = resolveAnchor(survey.samples, survey.maxAbs);
  const localMin = shiftOf(survey.min, shift);
  const localMax = shiftOf(survey.max, shift);
  const cell = preserve ? 1e-6 : chooseCell(localMin, localMax, survey.faceCount, targetTriangles);

  onProgress({
    title: preserve ? "Reading the scan…" : "Decimating the scan…",
    detail: preserve
      ? `${file.name} · ${formatBytes(file.size)} is read in pieces`
      : `About ${formatCount(survey.faceCount)} triangles → ${formatCount(targetTriangles)}`,
    progress: 0.32,
  });

  const built = await clusterFile(file, survey, shift, cell, (ratio) => {
    onProgress({
      title: preserve ? "Reading the scan…" : "Decimating the scan…",
      detail: `${file.name} · ${Math.round(ratio * 100)}%`,
      progress: 0.32 + ratio * 0.36,
    });
  });

  let object = built.object;
  let triangles = countMeshTriangles(object);
  if (!preserve && triangles > targetTriangles * 1.35) {
    triangles = decimateObject(object, targetTriangles);
  }
  if (triangles <= 0) {
    throw new UserError(`${file.name} collapsed to nothing while decimating. Try a higher triangle target.`);
  }

  const before = formatCount(survey.faceCount);
  const after = formatCount(triangles);
  notes.push(
    preserve
      ? `Read ${file.name} in pieces (${formatBytes(file.size)}, about ${after} triangles) so the whole file did not have to sit in memory as text.`
      : `Decimated ${file.name} from about ${before} triangles to ${after} so a ${formatBytes(file.size)} OBJ could load. Textures are unchanged.`,
  );
  if (survey.skipped > 0) {
    notes.push(
      `Skipped ${formatCount(survey.skipped)} vertex positions that were invalid or impossibly far from the scan.`,
    );
  }
  return { object, triangles, sourceTriangles: survey.faceCount, notes };
}

export function decimateObject(root: Object3D, targetTriangles: number): number {
  const meshes: Mesh[] = [];
  root.traverse((obj) => {
    if (isMesh(obj) && obj.geometry) meshes.push(obj);
  });
  const before = meshes.reduce((sum, mesh) => sum + geometryTriangles(mesh.geometry), 0);
  if (before <= targetTriangles || before <= 0) return before;
  for (const mesh of meshes) {
    const share = geometryTriangles(mesh.geometry) / before;
    const goal = Math.max(64, Math.round(targetTriangles * share));
    const next = clusterGeometry(mesh.geometry, goal);
    if (!next) continue;
    mesh.geometry.dispose();
    mesh.geometry = next;
  }
  return meshes.reduce((sum, mesh) => sum + geometryTriangles(mesh.geometry), 0);
}

type Survey = {
  vertexCount: number;
  uvCount: number;
  faceCount: number;
  skipped: number;
  samples: Anchor[];
  maxAbs: number;
  min: Anchor;
  max: Anchor;
};

async function surveyObj(file: File, onRatio: (ratio: number) => void): Promise<Survey> {
  let vertexCount = 0;
  let uvCount = 0;
  let faceCount = 0;
  let skipped = 0;
  let maxAbs = 0;
  const samples: Anchor[] = [];
  let sampleStep = 1;
  const min = { x: Infinity, y: Infinity, z: Infinity };
  const max = { x: -Infinity, y: -Infinity, z: -Infinity };
  let tightReady = false;
  let guess = { x: 0, y: 0, z: 0 };

  await forEachLine(file, (line) => {
    const head = word(line, 0).toLowerCase();
    if (head === "v") {
      const x = readNumber(line, 1);
      const y = readNumber(line, 2);
      const z = readNumber(line, 3);
      vertexCount += 1;
      if (x == null || y == null || z == null) {
        skipped += 1;
        return;
      }
      maxAbs = Math.max(maxAbs, Math.abs(x), Math.abs(y), Math.abs(z));
      if (vertexCount % sampleStep === 0) {
        samples.push({ x, y, z });
        if (samples.length >= 80) {
          sampleStep *= 2;
          const kept = samples.filter((_, index) => index % 2 === 0);
          samples.length = 0;
          samples.push(...kept);
        }
      }
      if (!tightReady && samples.length >= 16) {
        guess = medianOf(samples);
        tightReady = true;
      }
      const near = !tightReady || Math.max(Math.abs(x - guess.x), Math.abs(y - guess.y), Math.abs(z - guess.z)) < OUTLIER_METERS;
      if (near) {
        min.x = Math.min(min.x, x);
        min.y = Math.min(min.y, y);
        min.z = Math.min(min.z, z);
        max.x = Math.max(max.x, x);
        max.y = Math.max(max.y, y);
        max.z = Math.max(max.z, z);
      }
      if (vertexCount % 200_000 === 0) guess = medianOf(samples);
      return;
    }
    if (head === "vt") {
      uvCount += 1;
      return;
    }
    if (head === "f") faceCount += Math.max(tokens(line).length - 3, 0);
  }, onRatio);

  if (!Number.isFinite(min.x)) {
    min.x = min.y = min.z = 0;
    max.x = max.y = max.z = 0;
  }
  return { vertexCount, uvCount, faceCount, skipped, samples, maxAbs, min, max };
}

async function clusterFile(
  file: File,
  survey: Survey,
  shift: Anchor | null,
  cell: number,
  onRatio: (ratio: number) => void,
): Promise<{ object: Group }> {
  const positions = new Float32Array(survey.vertexCount * 3);
  const uvs = survey.uvCount > 0 ? new Float32Array(survey.uvCount * 2) : null;
  let vCount = 0;
  let uvCount = 0;
  const welder = new Welder(cell, survey.uvCount > 0);
  const buckets = new Map<string, IndexBuf>();
  let material = "";
  const order: string[] = [];

  await forEachLine(file, (line) => {
    const head = word(line, 0).toLowerCase();
    if (head === "v") {
      const rawX = readNumber(line, 1);
      const rawY = readNumber(line, 2);
      const rawZ = readNumber(line, 3);
      const slot = vCount * 3;
      vCount += 1;
      if (slot + 2 >= positions.length || rawX == null || rawY == null || rawZ == null) {
        if (slot + 2 < positions.length) positions[slot] = Number.NaN;
        return;
      }
      const x = rawX - (shift?.x ?? 0);
      const y = rawY - (shift?.y ?? 0);
      const z = rawZ - (shift?.z ?? 0);
      const far =
        Math.abs(x) > OUTLIER_METERS || Math.abs(y) > OUTLIER_METERS || Math.abs(z) > OUTLIER_METERS;
      if (far || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        positions[slot] = Number.NaN;
        return;
      }
      positions[slot] = x;
      positions[slot + 1] = y;
      positions[slot + 2] = z;
      return;
    }
    if (head === "vt" && uvs) {
      const u = readNumber(line, 1) ?? 0;
      const v = readNumber(line, 2) ?? 0;
      const slot = uvCount * 2;
      uvCount += 1;
      if (slot + 1 < uvs.length) {
        uvs[slot] = u;
        uvs[slot + 1] = v;
      }
      return;
    }
    if (head === "usemtl") {
      material = rest(line);
      return;
    }
    if (head !== "f") return;
    const face = tokens(line);
    if (face.length < 4) return;
    const corners: number[] = [];
    for (let i = 1; i < face.length; i += 1) {
      const corner = faceCorner(face[i] ?? "");
      const vertex = resolveIndex(corner.v, vCount);
      if (vertex < 0) return;
      const slot = vertex * 3;
      const x = positions[slot];
      const y = positions[slot + 1];
      const z = positions[slot + 2];
      if (x === undefined || !Number.isFinite(x) || y === undefined || z === undefined) return;
      let u = 0;
      let v = 0;
      if (uvs && corner.vt) {
        const uvIndex = resolveIndex(corner.vt, uvCount);
        if (uvIndex >= 0) {
          u = uvs[uvIndex * 2] ?? 0;
          v = uvs[uvIndex * 2 + 1] ?? 0;
        }
      }
      corners.push(welder.add(x, y, z, u, v));
    }
    if (corners.length < 3) return;
    let bucket = buckets.get(material);
    if (!bucket) {
      bucket = new IndexBuf();
      buckets.set(material, bucket);
      order.push(material);
    }
    const a = corners[0];
    if (a === undefined) return;
    for (let i = 1; i < corners.length - 1; i += 1) {
      const b = corners[i];
      const c = corners[i + 1];
      if (b === undefined || c === undefined || a === b || b === c || a === c) continue;
      bucket.push(a, b, c);
    }
  }, onRatio);

  if (welder.count < 3) {
    throw new UserError("Decimation kept no surface. Try a higher triangle target.");
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(welder.positions, 3));
  if (welder.hasUv) geometry.setAttribute("uv", new Float32BufferAttribute(welder.uvs, 2));
  const index = new IndexBuf();
  const materials: MeshStandardMaterial[] = [];
  for (const name of order) {
    const bucket = buckets.get(name);
    if (!bucket || bucket.count < 3) continue;
    const start = index.count;
    index.append(bucket);
    geometry.addGroup(start, index.count - start, materials.length);
    materials.push(neutralMaterial(name || "kiln-default"));
  }
  if (index.count < 3 || materials.length === 0) {
    throw new UserError("Decimation kept no triangles. Try a higher triangle target.");
  }
  geometry.setIndex(new Uint32BufferAttribute(index.toArray(), 1));
  geometry.computeVertexNormals();
  const mesh = new Mesh(geometry, materials.length === 1 ? materials[0] : materials);
  mesh.name = "decimated";
  const group = new Group();
  group.add(mesh);
  return { object: group };
}

function clusterGeometry(geometry: BufferGeometry, targetTriangles: number): BufferGeometry | null {
  const position = geometry.getAttribute("position");
  if (!position) return null;
  const uv = geometry.getAttribute("uv");
  const index = geometry.getIndex();
  geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  const min = box ? { x: box.min.x, y: box.min.y, z: box.min.z } : { x: 0, y: 0, z: 0 };
  const max = box ? { x: box.max.x, y: box.max.y, z: box.max.z } : { x: 1, y: 1, z: 1 };
  const before = geometryTriangles(geometry);
  const cell = chooseCell(min, max, before, targetTriangles);
  const welder = new Welder(cell, Boolean(uv));
  const buckets = new Map<number, IndexBuf>();
  const order: number[] = [];
  const triCount = before;
  for (let tri = 0; tri < triCount; tri += 1) {
    const corners: number[] = [];
    for (let k = 0; k < 3; k += 1) {
      const vertex = index ? index.getX(tri * 3 + k) : tri * 3 + k;
      const x = position.getX(vertex);
      const y = position.getY(vertex);
      const z = position.getZ(vertex);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        corners.length = 0;
        break;
      }
      const u = uv ? uv.getX(vertex) : 0;
      const v = uv ? uv.getY(vertex) : 0;
      corners.push(welder.add(x, y, z, u, v));
    }
    if (corners.length < 3) continue;
    const a = corners[0];
    const b = corners[1];
    const c = corners[2];
    if (a === undefined || b === undefined || c === undefined || a === b || b === c || a === c) continue;
    const materialIndex = materialAt(geometry, tri * 3);
    let bucket = buckets.get(materialIndex);
    if (!bucket) {
      bucket = new IndexBuf();
      buckets.set(materialIndex, bucket);
      order.push(materialIndex);
    }
    bucket.push(a, b, c);
  }
  if (welder.count < 3) return null;
  const indices = new IndexBuf();
  const next = new BufferGeometry();
  next.setAttribute("position", new Float32BufferAttribute(welder.positions, 3));
  if (welder.hasUv) next.setAttribute("uv", new Float32BufferAttribute(welder.uvs, 2));
  for (const materialIndex of order) {
    const bucket = buckets.get(materialIndex);
    if (!bucket || bucket.count < 3) continue;
    const start = indices.count;
    indices.append(bucket);
    next.addGroup(start, indices.count - start, materialIndex);
  }
  if (indices.count < 3) return null;
  next.setIndex(new Uint32BufferAttribute(indices.toArray(), 1));
  next.computeVertexNormals();
  return next;
}

class Welder {
  private readonly map = new Map<bigint, number>();
  readonly positions: number[] = [];
  readonly uvs: number[] = [];
  hasUv = false;
  private readonly cell: number;
  private readonly useUv: boolean;

  constructor(cell: number, useUv: boolean) {
    this.cell = cell;
    this.useUv = useUv;
  }

  get count() {
    return this.positions.length / 3;
  }

  add(x: number, y: number, z: number, u: number, v: number) {
    const cell = this.cell > 0 ? this.cell : 1e-6;
    const key = pack(
      Math.round(x / cell),
      Math.round(y / cell),
      Math.round(z / cell),
      this.useUv ? Math.round(u / UV_CELL) : 0,
      this.useUv ? Math.round(v / UV_CELL) : 0,
    );
    const found = this.map.get(key);
    if (found !== undefined) return found;
    const index = this.count;
    this.positions.push(x, y, z);
    if (this.useUv) {
      this.hasUv = true;
      this.uvs.push(u, v);
    }
    this.map.set(key, index);
    return index;
  }
}

class IndexBuf {
  private data = new Uint32Array(1024);
  count = 0;

  push(a: number, b: number, c: number) {
    if (this.count + 3 > this.data.length) this.grow(this.count + 3);
    this.data[this.count++] = a;
    this.data[this.count++] = b;
    this.data[this.count++] = c;
  }

  append(other: IndexBuf) {
    if (this.count + other.count > this.data.length) this.grow(this.count + other.count);
    this.data.set(other.data.subarray(0, other.count), this.count);
    this.count += other.count;
  }

  toArray() {
    return this.data.subarray(0, this.count);
  }

  private grow(needed: number) {
    let size = this.data.length;
    while (size < needed) size *= 2;
    const next = new Uint32Array(size);
    next.set(this.data.subarray(0, this.count));
    this.data = next;
  }
}

function chooseCell(min: Anchor, max: Anchor, faceCount: number, targetTriangles: number): number {
  const dx = Math.max(max.x - min.x, 1e-4);
  const dy = Math.max(max.y - min.y, 1e-4);
  const dz = Math.max(max.z - min.z, 1e-4);
  const diagonal = Math.hypot(dx, dy, dz);
  if (!(faceCount > targetTriangles)) return Math.max(diagonal / 20000, 1e-6);
  const spacing = diagonal / Math.max(Math.sqrt(faceCount), 1);
  const cell = spacing * Math.sqrt(faceCount / targetTriangles) * 0.9;
  return Math.min(Math.max(cell, diagonal / 8192), diagonal / 6);
}

function pack(qx: number, qy: number, qz: number, qu: number, qv: number): bigint {
  const bias = 1 << 26;
  const mask = (1n << 27n) - 1n;
  const part = (value: number, shift: bigint) => (BigInt(value + bias) & mask) << shift;
  return part(qx, 0n) | part(qy, 27n) | part(qz, 54n) | part(qu, 81n) | part(qv, 108n);
}

function neutralMaterial(name: string) {
  const material = new MeshStandardMaterial({
    name,
    color: 0xc8c1b6,
    roughness: 0.84,
    metalness: 0,
  });
  return material;
}

function materialAt(geometry: BufferGeometry, indexStart: number) {
  for (const group of geometry.groups) {
    if (indexStart >= group.start && indexStart < group.start + group.count) return group.materialIndex ?? 0;
  }
  return 0;
}

function geometryTriangles(geometry: BufferGeometry) {
  const index = geometry.getIndex();
  const count = index ? index.count : (geometry.getAttribute("position")?.count ?? 0);
  return Math.floor(count / 3);
}

function countMeshTriangles(root: Object3D) {
  let total = 0;
  root.traverse((obj) => {
    if (isMesh(obj) && obj.geometry) total += geometryTriangles(obj.geometry);
  });
  return total;
}

function shiftOf(point: Anchor, shift: Anchor | null): Anchor {
  if (!shift) return point;
  return { x: point.x - shift.x, y: point.y - shift.y, z: point.z - shift.z };
}

function medianOf(samples: Anchor[]): Anchor {
  if (samples.length === 0) return { x: 0, y: 0, z: 0 };
  const mid = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[sorted.length >> 1] ?? 0;
  };
  return { x: mid(samples.map((sample) => sample.x)), y: mid(samples.map((sample) => sample.y)), z: mid(samples.map((sample) => sample.z)) };
}

function faceCorner(token: string) {
  const slash = token.indexOf("/");
  if (slash < 0) return { v: Number(token), vt: 0 };
  const next = token.indexOf("/", slash + 1);
  const vt = Number(token.slice(slash + 1, next < 0 ? undefined : next));
  return { v: Number(token.slice(0, slash)), vt: Number.isFinite(vt) ? vt : 0 };
}

function resolveIndex(index: number, count: number) {
  if (!Number.isFinite(index) || index === 0) return -1;
  const resolved = index > 0 ? index - 1 : count + index;
  return resolved >= 0 && resolved < count ? resolved : -1;
}

function word(line: string, index: number) {
  return tokens(line)[index] ?? "";
}

function rest(line: string) {
  const trimmed = line.trim();
  const space = trimmed.search(/\s/);
  return space < 0 ? "" : trimmed.slice(space).trim();
}

function tokens(line: string) {
  const out: string[] = [];
  const n = line.length;
  let i = 0;
  while (i < n) {
    const code = line.charCodeAt(i);
    if (code === 32 || code === 9 || code === 13) {
      i += 1;
      continue;
    }
    let j = i + 1;
    while (j < n) {
      const next = line.charCodeAt(j);
      if (next === 32 || next === 9 || next === 13) break;
      j += 1;
    }
    out.push(line.slice(i, j));
    i = j;
  }
  return out;
}

function readNumber(line: string, index: number) {
  const token = tokens(line)[index];
  if (!token) return null;
  const value = Number(token);
  return Number.isFinite(value) ? value : null;
}

function objEncoding(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  const n = Math.min(bytes.length, 256);
  let zeros = 0;
  for (let i = 1; i < n; i += 2) if (bytes[i] === 0) zeros += 1;
  return zeros > n / 8 ? "utf-16le" : "utf-8";
}

async function forEachLine(file: File, visit: (line: string) => void, onRatio: (ratio: number) => void) {
  if (typeof file.stream !== "function") {
    throw new UserError(`This browser can’t stream ${file.name}. Decimate the scan in the scanner and try again.`);
  }
  const reader = file.stream().getReader();
  let decoder = new TextDecoder();
  let primed = false;
  let leftover = "";
  let read = 0;
  let lastYield = performance.now();
  const take = async (text: string, end: boolean) => {
    const parts = text.split("\n");
    if (!end) leftover = parts.pop() ?? "";
    for (const part of parts) {
      const line = part.endsWith("\r") ? part.slice(0, -1) : part;
      if (!line || line.startsWith("#")) continue;
      visit(line);
    }
    if (performance.now() - lastYield > 200) {
      onRatio(file.size > 0 ? Math.min(read / file.size, 0.99) : 0);
      await new Promise((resolve) => setTimeout(resolve, 0));
      lastYield = performance.now();
    }
  };
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      read += chunk.value.byteLength;
      const bytes = chunk.value;
      if (!primed) {
        primed = true;
        decoder = new TextDecoder(objEncoding(bytes));
      }
      await take(leftover + decoder.decode(bytes, { stream: true }), false);
    }
    await take(leftover + decoder.decode(), true);
    onRatio(1);
  } finally {
    reader.releaseLock();
  }
}
