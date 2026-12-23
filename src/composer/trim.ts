import {
  BufferAttribute,
  BufferGeometry,
  ClampToEdgeWrapping,
  InterleavedBufferAttribute,
  MirroredRepeatWrapping,
  Uint32BufferAttribute,
  Vector2,
  type Material,
  type Mesh,
  type MeshStandardMaterial,
  type Object3D,
  type Texture,
} from "three";
import { countTriangles, isMesh, isSharedTexture, materialsOf } from "@/composer/materials";
import { formatCount } from "@/composer/format";
import type { ProgressUpdate } from "@/composer/types";

export type TrimStats = {
  removed: number;
  kept: number;
  cutout: boolean;
  skipped: boolean;
};

const KEEP = 0;
const DROP_ALPHA = 1;
const DROP_FILLER = 3;

const RASTER_MAX = 768;
const FILLER_SHARE = 0.06;
const FILLER_CAP = 0.5;
const VERY_FLAT = 3;
const DETAIL_DILATE = 8;
const PAD_ERODE = 2;
const uvTemp = new Vector2();

type Raster = {
  data: Uint8ClampedArray;
  w: number;
  h: number;
  hasAlpha: boolean;
  filler: { r: number; g: number; b: number } | null;
  mask: Uint8Array | null;
};

type Span = { start: number; count: number; materialIndex: number };

const none: TrimStats = { removed: 0, kept: 0, cutout: false, skipped: false };

/**
 * Drops a triangle only when every sample sits on padding that touches the
 * image border. Grain, a different color, an untextured material, or a corner
 * shared with a kept face leaves the triangle in place. Android uses the same
 * rule in trim.cpp.
 */
export async function trimEmptySurfaces(
  root: Object3D,
  options?: { force?: boolean; onProgress?: (progress: ProgressUpdate) => void; signal?: AbortSignal },
): Promise<TrimStats> {
  if (typeof document === "undefined") {
    return { ...none, kept: countTriangles(root) };
  }
  try {
    return await trimRoot(root, options?.force === true, options?.onProgress, options?.signal);
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    return { ...none, kept: countTriangles(root) };
  }
}

async function trimRoot(
  root: Object3D,
  force: boolean,
  onProgress?: (progress: ProgressUpdate) => void,
  signal?: AbortSignal,
): Promise<TrimStats> {
  const meshes: Mesh[] = [];
  root.traverse((obj) => {
    if (!isMesh(obj) || !obj.geometry || (obj as { isInstancedMesh?: boolean }).isInstancedMesh) return;
    const position = obj.geometry.getAttribute("position");
    if (!position || position.count < 3) return;
    meshes.push(obj);
  });
  if (meshes.length === 0) return none;

  const seen = new Set<string>();
  for (const mesh of meshes) {
    const id = mesh.geometry.uuid;
    if (seen.has(id)) mesh.geometry = mesh.geometry.clone();
    seen.add(mesh.geometry.uuid);
  }

  const rasters = new Map<string, Raster | null>();
  let cutout = false;

  const jobs: {
    mesh: Mesh;
    geometry: BufferGeometry;
    reasons: Uint8Array;
    spans: ReturnType<typeof groupSpans>;
    triangles: number;
  }[] = [];
  let scanned = 0;
  let scanTotal = 0;
  for (const mesh of meshes) {
    const indexCount = mesh.geometry.index ? mesh.geometry.index.count : mesh.geometry.getAttribute("position").count;
    scanTotal += Math.floor(indexCount / 3);
  }
  for (const mesh of meshes) {
    const geometry = mesh.geometry;
    const indexCount = geometry.index ? geometry.index.count : geometry.getAttribute("position").count;
    const triangles = Math.floor(indexCount / 3);
    const reasons = new Uint8Array(triangles);
    const spans = groupSpans(geometry, indexCount);
    if (Object.keys(geometry.morphAttributes).length > 0) {
      jobs.push({ mesh, geometry, reasons, spans, triangles });
      continue;
    }
    const uv = geometry.getAttribute("uv");
    for (const span of spans) {
      const material = materialAt(mesh, span.materialIndex);
      const standard = asStandard(material);
      const start = Math.floor(span.start / 3);
      const end = Math.min(triangles, Math.floor((span.start + span.count) / 3));
      const mapRaster = isPhotoMap(standard.map) ? rasterFor(standard.map, rasters) : null;
      const alphaRaster = standard.alphaMap && !isSharedTexture(standard.alphaMap) ? rasterFor(standard.alphaMap, rasters) : null;
      if (mapRaster?.hasAlpha || alphaRaster?.hasAlpha || standard.alphaMap) {
        if ((standard.alphaTest ?? 0) < 0.5) {
          standard.alphaTest = 0.5;
          standard.transparent = false;
          standard.depthWrite = true;
          standard.needsUpdate = true;
          cutout = true;
        }
      }
      for (let tri = start; tri < end; tri += 1) {
        scanned += 1;
        if ((scanned & 16383) === 0) {
          if (signal?.aborted) throw new DOMException("cancelled", "AbortError");
          onProgress?.({
            title: "Trimming empty texture…",
            detail: scanTotal > 0 ? `${formatCount(scanned)} of ${formatCount(scanTotal)} triangles.` : "Checking the surface.",
            progress: scanTotal > 0 ? scanned / scanTotal : null,
          });
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
        if (!mapRaster && !alphaRaster) continue;
        const kind = triangleKind(geometry, tri, uv, standard, mapRaster, alphaRaster);
        if (kind !== KEEP) reasons[tri] = kind;
      }
    }
    jobs.push({ mesh, geometry, reasons, spans, triangles });
  }

  protectSeams(jobs);

  let total = 0;
  let filler = 0;
  for (const job of jobs) {
    total += job.triangles;
    for (let i = 0; i < job.reasons.length; i += 1) {
      if (job.reasons[i] === DROP_FILLER) filler += 1;
    }
  }
  if (total === 0) return { ...none, cutout };

  const blockFiller = !force && filler / total > FILLER_CAP;
  const dropping = (reason: number) => {
    if (reason === KEEP) return false;
    if (reason === DROP_FILLER && blockFiller) return false;
    return true;
  };
  let removed = 0;
  for (const job of jobs) {
    for (let i = 0; i < job.reasons.length; i += 1) {
      if (dropping(job.reasons[i] ?? 0)) removed += 1;
    }
  }
  const kept = total - removed;
  if (removed === 0) {
    return { removed: 0, kept, cutout, skipped: blockFiller && filler > 0 };
  }
  if (kept <= 0) {
    return { removed: 0, kept: total, cutout, skipped: true };
  }

  for (const job of jobs) {
    let meshRemoved = 0;
    for (let i = 0; i < job.reasons.length; i += 1) {
      if (dropping(job.reasons[i] ?? 0)) meshRemoved += 1;
    }
    if (meshRemoved === 0) continue;
    if (meshRemoved >= job.triangles) {
      job.mesh.parent?.remove(job.mesh);
      job.geometry.dispose();
      continue;
    }
    rewriteGeometry(job.mesh, job.geometry, job.reasons, job.spans, dropping);
  }

  return { removed, kept, cutout, skipped: blockFiller && filler > 0 };
}

function rewriteGeometry(
  mesh: Mesh,
  geometry: BufferGeometry,
  reasons: Uint8Array,
  spans: Span[],
  dropping: (reason: number) => boolean,
) {
  const position = geometry.getAttribute("position");
  const source = geometry.getIndex();
  const indexCount = source ? source.count : position.count;
  const out = new Uint32Array(indexCount);
  const groups: Span[] = [];
  let written = 0;
  for (const span of spans) {
    const groupStart = written;
    const start = Math.floor(span.start / 3);
    const end = Math.min(reasons.length, Math.floor((span.start + span.count) / 3));
    for (let tri = start; tri < end; tri += 1) {
      if (dropping(reasons[tri] ?? 0)) continue;
      const base = tri * 3;
      out[written++] = source ? source.getX(base) : base;
      out[written++] = source ? source.getX(base + 1) : base + 1;
      out[written++] = source ? source.getX(base + 2) : base + 2;
    }
    const count = written - groupStart;
    if (count > 0) groups.push({ start: groupStart, count, materialIndex: span.materialIndex });
  }
  if (written === 0) return;

  const interleaved = Object.values(geometry.attributes).some(
    (attr) => (attr as InterleavedBufferAttribute).isInterleavedBufferAttribute,
  );
  if (interleaved) {
    const index = out.slice(0, written);
    geometry.setIndex(new Uint32BufferAttribute(index, 1));
    applyGroups(mesh, geometry, groups);
    geometry.computeVertexNormals();
    geometry.boundingBox = null;
    geometry.boundingSphere = null;
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    return;
  }

  const redirect = new Int32Array(position.count);
  redirect.fill(-1);
  let unique = 0;
  for (let i = 0; i < written; i += 1) {
    const vertex = out[i] ?? 0;
    if (redirect[vertex] === -1) redirect[vertex] = unique++;
  }
  const remapped = new Uint32Array(written);
  for (let i = 0; i < written; i += 1) remapped[i] = redirect[out[i] ?? 0] ?? 0;

  const names = Object.keys(geometry.attributes).filter((name) => name !== "normal");
  const built: { name: string; attribute: BufferAttribute }[] = [];
  for (const name of names) {
    const attr = geometry.getAttribute(name) as BufferAttribute;
    const sourceArray = attr.array as ArrayLike<number>;
    const Ctor = (attr.array as unknown as { constructor: new (length: number) => Float32Array }).constructor;
    const next = new Ctor(unique * attr.itemSize);
    for (let old = 0; old < position.count; old += 1) {
      const slot = redirect[old] ?? -1;
      if (slot < 0) continue;
      const from = old * attr.itemSize;
      const to = slot * attr.itemSize;
      for (let channel = 0; channel < attr.itemSize; channel += 1) {
        next[to + channel] = sourceArray[from + channel] ?? 0;
      }
    }
    built.push({ name, attribute: new BufferAttribute(next, attr.itemSize, attr.normalized) });
  }

  geometry.dispose();
  for (const item of built) geometry.setAttribute(item.name, item.attribute);
  geometry.setIndex(new Uint32BufferAttribute(remapped, 1));
  geometry.setDrawRange(0, Infinity);
  applyGroups(mesh, geometry, groups);
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
}

function applyGroups(mesh: Mesh, geometry: BufferGeometry, groups: Span[]) {
  geometry.clearGroups();
  if (!Array.isArray(mesh.material)) return;
  if (groups.length <= 1) {
    const only = groups[0];
    const materials = mesh.material;
    mesh.material = (only ? materials[only.materialIndex] : materials[0]) ?? materials[0];
    return;
  }
  for (const group of groups) geometry.addGroup(group.start, group.count, group.materialIndex);
}

function triangleKind(
  geometry: BufferGeometry,
  tri: number,
  uv: BufferAttribute | InterleavedBufferAttribute | undefined,
  material: MeshStandardMaterial,
  mapRaster: Raster | null,
  alphaRaster: Raster | null,
): number {
  if (!uv) return KEEP;
  const corners: [number, number][] = [];
  for (let corner = 0; corner < 3; corner += 1) {
    const vertex = vertexAt(geometry, tri * 3 + corner);
    const point = readUv(uv, vertex);
    if (!point) return KEEP;
    corners.push(point);
  }
  const area =
    (corners[1][0] - corners[0][0]) * (corners[2][1] - corners[0][1]) -
    (corners[1][1] - corners[0][1]) * (corners[2][0] - corners[0][0]);
  if (Math.abs(area) < 1e-8) return KEEP;
  const mid = (a: [number, number], b: [number, number]): [number, number] => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const samples: [number, number][] = [
    corners[0],
    corners[1],
    corners[2],
    mid(corners[0], corners[1]),
    mid(corners[1], corners[2]),
    mid(corners[2], corners[0]),
    [(corners[0][0] + corners[1][0] + corners[2][0]) / 3, (corners[0][1] + corners[1][1] + corners[2][1]) / 3],
  ];
  const raster = mapRaster ?? alphaRaster;
  const texture = mapRaster ? material.map : material.alphaMap;
  if (!raster?.mask || !texture) return KEEP;
  let alphaHits = 0;
  for (const point of samples) {
    const texel = sampleAt(raster, texture, point[0], point[1]);
    if (!texel || !raster.mask[texel.y * raster.w + texel.x]) return KEEP;
    if (texel.a < 8) alphaHits += 1;
  }
  return alphaHits === samples.length ? DROP_ALPHA : DROP_FILLER;
}

function vertexAt(geometry: BufferGeometry, slot: number): number {
  const index = geometry.getIndex();
  return index ? index.getX(slot) : slot;
}

function readUv(uv: BufferAttribute | InterleavedBufferAttribute, vertex: number): [number, number] | null {
  if (vertex < 0 || vertex >= uv.count) return null;
  if ((uv as InterleavedBufferAttribute).isInterleavedBufferAttribute) {
    const u = uv.getX(vertex);
    const v = uv.getY(vertex);
    return Number.isFinite(u) && Number.isFinite(v) ? [u, v] : null;
  }
  const array = (uv as BufferAttribute).array as ArrayLike<number>;
  const index = vertex * uv.itemSize;
  const u = array[index];
  const v = array[index + 1];
  if (u === undefined || v === undefined || !Number.isFinite(u) || !Number.isFinite(v)) return null;
  return [u, v];
}

function sampleAt(raster: Raster, texture: Texture, u: number, v: number) {
  if (texture.matrixAutoUpdate) texture.updateMatrix();
  uvTemp.set(u, v).applyMatrix3(texture.matrix);
  let su = wrapUv(uvTemp.x, texture.wrapS);
  let sv = wrapUv(uvTemp.y, texture.wrapT);
  if (texture.flipY) sv = 1 - sv;
  if (!Number.isFinite(su) || !Number.isFinite(sv)) return null;
  const x = Math.min(raster.w - 1, Math.max(0, Math.floor(su * raster.w)));
  const y = Math.min(raster.h - 1, Math.max(0, Math.floor(sv * raster.h)));
  const index = (y * raster.w + x) * 4;
  return {
    r: raster.data[index] ?? 0,
    g: raster.data[index + 1] ?? 0,
    b: raster.data[index + 2] ?? 0,
    a: raster.data[index + 3] ?? 255,
    x,
    y,
  };
}

function wrapUv(value: number, mode: number): number {
  if (!Number.isFinite(value)) return 0;
  if (mode === ClampToEdgeWrapping) return Math.min(1 - 1e-6, Math.max(0, value));
  const tiled = value - Math.floor(value);
  if (mode === MirroredRepeatWrapping) {
    return Math.abs(Math.floor(value)) % 2 === 0 ? tiled : 1 - tiled;
  }
  return tiled;
}

function rasterFor(texture: Texture, cache: Map<string, Raster | null>): Raster | null {
  const cached = cache.get(texture.uuid);
  if (cached !== undefined) return cached;
  const raster = readRaster(texture);
  cache.set(texture.uuid, raster);
  return raster;
}

function readRaster(texture: Texture): Raster | null {
  const image = texture.image as (CanvasImageSource & { width?: number; height?: number }) | undefined;
  if (!image?.width || !image.height) return null;
  const scale = Math.min(1, RASTER_MAX / Math.max(image.width, image.height));
  const w = Math.max(1, Math.round(image.width * scale));
  const h = Math.max(1, Math.round(image.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  try {
    ctx.drawImage(image, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    return analyze(data, w, h);
  } catch {
    return null;
  }
}

function analyze(data: Uint8ClampedArray, w: number, h: number): Raster {
  const pixels = w * h;
  const bins = 32 * 32 * 32;
  const counts = new Uint32Array(bins);
  const sumR = new Uint32Array(bins);
  const sumG = new Uint32Array(bins);
  const sumB = new Uint32Array(bins);
  let low = 0;
  let high = 0;
  let flat = 0;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const index = (y * w + x) * 4;
      const alpha = data[index + 3] ?? 0;
      if (alpha < 128) {
        low += 1;
        continue;
      }
      if (alpha > 250) high += 1;
      if (!locallyFlat(data, w, h, x, y)) continue;
      const r = data[index] ?? 0;
      const g = data[index + 1] ?? 0;
      const b = data[index + 2] ?? 0;
      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      counts[key] = (counts[key] ?? 0) + 1;
      sumR[key] = (sumR[key] ?? 0) + r;
      sumG[key] = (sumG[key] ?? 0) + g;
      sumB[key] = (sumB[key] ?? 0) + b;
      flat += 1;
    }
  }
  let best = 0;
  let bestKey = -1;
  for (let key = 0; key < bins; key += 1) {
    const count = counts[key] ?? 0;
    if (count > best) {
      best = count;
      bestKey = key;
    }
  }
  let filler: Raster["filler"] = null;
  if (bestKey >= 0 && best >= pixels * FILLER_SHARE && (flat === 0 || best >= flat * 0.34)) {
    filler = {
      r: Math.round((sumR[bestKey] ?? 0) / best),
      g: Math.round((sumG[bestKey] ?? 0) / best),
      b: Math.round((sumB[bestKey] ?? 0) / best),
    };
  }
  const raster: Raster = {
    data,
    w,
    h,
    hasAlpha: low > pixels * 0.008 && high > pixels * 0.05,
    filler,
    mask: null,
  };
  raster.mask = paddingMask(raster);
  return raster;
}

function paddingMask(raster: Raster): Uint8Array | null {
  const { data, w, h, filler } = raster;
  const count = w * h;
  const chroma = filler ? Math.max(filler.r, filler.g, filler.b) - Math.min(filler.r, filler.g, filler.b) : 255;
  const fillerOk = Boolean(filler) && chroma <= 14;
  const candidate = new Uint8Array(count);
  const detail = new Uint8Array(count);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const index = (y * w + x) * 4;
      const slot = y * w + x;
      let pad = (data[index + 3] ?? 255) < 8;
      if (!pad && fillerOk && filler) {
        pad =
          Math.abs((data[index] ?? 0) - filler.r) <= 6 &&
          Math.abs((data[index + 1] ?? 0) - filler.g) <= 6 &&
          Math.abs((data[index + 2] ?? 0) - filler.b) <= 6 &&
          veryFlat(data, w, h, x, y);
      }
      candidate[slot] = pad ? 1 : 0;
      detail[slot] = pad ? 0 : 1;
    }
  }
  const protectedDetail = grow(detail, w, h, DETAIL_DILATE, true);
  const pad = new Uint8Array(count);
  const queue: number[] = [];
  const push = (x: number, y: number) => {
    const slot = y * w + x;
    if (pad[slot] || !candidate[slot] || protectedDetail[slot]) return;
    pad[slot] = 1;
    queue.push(slot);
  };
  for (let x = 0; x < w; x += 1) {
    push(x, 0);
    if (h > 1) push(x, h - 1);
  }
  for (let y = 0; y < h; y += 1) {
    push(0, y);
    if (w > 1) push(w - 1, y);
  }
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const slot = queue[cursor] ?? 0;
    const x = slot % w;
    const y = Math.floor(slot / w);
    if (x > 0) push(x - 1, y);
    if (x + 1 < w) push(x + 1, y);
    if (y > 0) push(x, y - 1);
    if (y + 1 < h) push(x, y + 1);
  }
  const eroded = grow(pad, w, h, PAD_ERODE, false);
  for (let i = 0; i < count; i += 1) if (eroded[i]) return eroded;
  return null;
}

function grow(src: Uint8Array, w: number, h: number, radius: number, dilate: boolean): Uint8Array {
  let cur = src;
  for (let step = 0; step < radius; step += 1) {
    const next = new Uint8Array(cur.length);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const slot = y * w + x;
        let hit = cur[slot] === 1;
        if (dilate && !hit) {
          for (let dy = -1; dy <= 1 && !hit; dy += 1) {
            for (let dx = -1; dx <= 1; dx += 1) {
              const xx = x + dx;
              const yy = y + dy;
              if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
              if (cur[yy * w + xx]) hit = true;
            }
          }
        }
        if (!dilate && hit) {
          for (let dy = -1; dy <= 1 && hit; dy += 1) {
            for (let dx = -1; dx <= 1; dx += 1) {
              if (dx === 0 && dy === 0) continue;
              const xx = x + dx;
              const yy = y + dy;
              if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
              if (!cur[yy * w + xx]) hit = false;
            }
          }
        }
        next[slot] = hit ? 1 : 0;
      }
    }
    cur = next;
  }
  return cur;
}

function protectSeams(jobs: { geometry: BufferGeometry; reasons: Uint8Array; triangles: number }[]) {
  for (const job of jobs) {
    const position = job.geometry.getAttribute("position");
    if (!position) continue;
    const used = new Uint8Array(position.count);
    for (let tri = 0; tri < job.triangles; tri += 1) {
      if ((job.reasons[tri] ?? KEEP) !== KEEP) continue;
      for (let corner = 0; corner < 3; corner += 1) {
        const vertex = vertexAt(job.geometry, tri * 3 + corner);
        if (vertex >= 0 && vertex < used.length) used[vertex] = 1;
      }
    }
    for (let tri = 0; tri < job.triangles; tri += 1) {
      if ((job.reasons[tri] ?? KEEP) === KEEP) continue;
      for (let corner = 0; corner < 3; corner += 1) {
        const vertex = vertexAt(job.geometry, tri * 3 + corner);
        if (vertex >= 0 && vertex < used.length && used[vertex]) {
          job.reasons[tri] = KEEP;
          break;
        }
      }
    }
  }
}

function veryFlat(data: Uint8ClampedArray, w: number, h: number, x: number, y: number): boolean {
  const index = (y * w + x) * 4;
  const r = data[index] ?? 0;
  const g = data[index + 1] ?? 0;
  const b = data[index + 2] ?? 0;
  let acc = 0;
  let n = 0;
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      if (dx === 0 && dy === 0) continue;
      const xx = x + dx;
      const yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      const neighbor = (yy * w + xx) * 4;
      acc += Math.abs((data[neighbor] ?? 0) - r) + Math.abs((data[neighbor + 1] ?? 0) - g) + Math.abs((data[neighbor + 2] ?? 0) - b);
      n += 1;
    }
  }
  return n > 0 && acc / n <= VERY_FLAT;
}

function locallyFlat(data: Uint8ClampedArray, w: number, h: number, x: number, y: number): boolean {
  const index = (y * w + x) * 4;
  const r = data[index] ?? 0;
  const g = data[index + 1] ?? 0;
  const b = data[index + 2] ?? 0;
  let acc = 0;
  let n = 0;
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      if (dx === 0 && dy === 0) continue;
      const xx = x + dx;
      const yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      const neighbor = (yy * w + xx) * 4;
      acc += Math.abs((data[neighbor] ?? 0) - r) + Math.abs((data[neighbor + 1] ?? 0) - g) + Math.abs((data[neighbor + 2] ?? 0) - b);
      n += 1;
    }
  }
  return n > 0 && acc / n <= 24;
}

function groupSpans(geometry: BufferGeometry, indexCount: number): Span[] {
  if (geometry.groups.length === 0) return [{ start: 0, count: indexCount, materialIndex: 0 }];
  const spans = [...geometry.groups]
    .map((group) => ({
      start: group.start,
      count: group.count,
      materialIndex: group.materialIndex ?? 0,
    }))
    .sort((a, b) => a.start - b.start);
  const filled: Span[] = [];
  let cursor = 0;
  for (const span of spans) {
    if (span.start > cursor) filled.push({ start: cursor, count: span.start - cursor, materialIndex: 0 });
    filled.push(span);
    cursor = Math.max(cursor, span.start + span.count);
  }
  if (cursor < indexCount) filled.push({ start: cursor, count: indexCount - cursor, materialIndex: 0 });
  return filled;
}

function materialAt(mesh: Mesh, index: number): Material {
  const materials = materialsOf(mesh);
  return materials[index] ?? materials[0];
}

function asStandard(material: Material): MeshStandardMaterial {
  return material as MeshStandardMaterial;
}

function isPhotoMap(texture: Texture | null | undefined): texture is Texture {
  if (!texture || isSharedTexture(texture)) return false;
  const image = texture.image as { width?: number; height?: number } | undefined;
  return Boolean(image?.width && image.height);
}
