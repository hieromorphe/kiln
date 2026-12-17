import {
  BufferGeometry,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  SRGBColorSpace,
  Texture,
  Uint32BufferAttribute,
  Vector3,
} from "three";
import { UserError, formatBytes, formatCount, hostLimits } from "./format.ts";
import { resolveAnchor, type Anchor } from "./rebase.ts";
import type { ProgressUpdate } from "./types.ts";

const UV_CELL = 1 / 256;
const OUTLIER_METERS = 200_000;
const TEXTURE_CAP = 4096;
const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

type GltfJson = {
  scene?: number;
  scenes?: Array<{ nodes?: number[] }>;
  nodes?: GltfNode[];
  meshes?: Array<{ primitives?: GltfPrimitive[] }>;
  materials?: GltfMaterial[];
  textures?: Array<{ source?: number }>;
  images?: GltfImage[];
  accessors?: GltfAccessor[];
  bufferViews?: GltfBufferView[];
  buffers?: Array<{ uri?: string; byteLength?: number }>;
  extensionsRequired?: string[];
  extensionsUsed?: string[];
};

type GltfNode = {
  mesh?: number;
  children?: number[];
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
};

type GltfPrimitive = {
  attributes?: { POSITION?: number; TEXCOORD_0?: number };
  indices?: number;
  material?: number;
  mode?: number;
  extensions?: Record<string, unknown>;
};

type GltfMaterial = {
  name?: string;
  pbrMetallicRoughness?: {
    baseColorFactor?: number[];
    baseColorTexture?: { index?: number };
  };
};

type GltfImage = { uri?: string; mimeType?: string; bufferView?: number };
type GltfAccessor = {
  bufferView?: number;
  byteOffset?: number;
  componentType?: number;
  count?: number;
  type?: string;
  normalized?: boolean;
  sparse?: unknown;
};
type GltfBufferView = { buffer?: number; byteOffset?: number; byteLength?: number; byteStride?: number };

type BinSource = { file: File; offset: number };
type LoadedPrim = {
  material: number;
  positions: Float32Array;
  uvs: Float32Array | null;
  indices: Uint32Array | null;
  matrix: Matrix4;
};

export async function decimateGltfBundle(
  file: File,
  resources: File[],
  targetTriangles: number,
  onProgress: (progress: ProgressUpdate) => void,
): Promise<{ object: Group; triangles: number; notes: string[] }> {
  onProgress({
    title: "Reading the scan…",
    detail: `${file.name} · thinning while loading so the full mesh never sits in memory`,
    progress: 0.08,
  });
  const doc = await openDocument(file, resources);
  assertDecodable(file, doc.json);
  const instances = meshInstances(doc.json);
  const prims = await loadPrimitives(doc, instances, (ratio) => {
    onProgress({
      title: "Reading geometry…",
      detail: `${file.name} · ${Math.round(ratio * 100)}%`,
      progress: 0.16 + ratio * 0.24,
    });
  });
  if (prims.length === 0) throw new UserError(`${file.name} did not contain any triangles to decimate.`);

  const survey = surveyPositions(prims);
  if (survey.triangles <= 0) throw new UserError(`${file.name} did not contain any triangles to decimate.`);
  const { shift, notes } = resolveAnchor(survey.samples, survey.maxAbs);
  const cell = chooseCell(moved(survey.min, shift), moved(survey.max, shift), survey.triangles, targetTriangles);

  onProgress({
    title: "Decimating the scan…",
    detail: `About ${formatCount(survey.triangles)} triangles → ${formatCount(targetTriangles)}`,
    progress: 0.44,
  });
  const built = await weldPrimitives(prims, shift, cell, (ratio) => {
    onProgress({
      title: "Decimating the scan…",
      detail: `${file.name} · ${Math.round(ratio * 100)}%`,
      progress: 0.44 + ratio * 0.36,
    });
  });

  onProgress({ title: "Loading textures…", detail: file.name, progress: 0.84 });
  const materials = await materialsFor(doc, built.order, file, resources, notes);
  const geometry = built.geometry;
  const mesh = new Mesh(geometry, materials.length === 1 ? materials[0] : materials);
  mesh.name = file.name.replace(/\.(glb|gltf)$/i, "") || "decimated";
  const object = new Group();
  object.name = mesh.name;
  object.add(mesh);

  const triangles = Math.floor((geometry.getIndex()?.count ?? 0) / 3);
  if (triangles <= 0) {
    throw new UserError(`${file.name} collapsed to nothing while decimating. Try a higher triangle target.`);
  }
  notes.push(
    `Decimated ${file.name} from about ${formatCount(survey.triangles)} triangles to ${formatCount(triangles)} so a ${formatBytes(file.size)} model could load. Textures are unchanged.`,
  );
  return { object, triangles, notes };
}

async function openDocument(file: File, resources: File[]): Promise<{ json: GltfJson; bins: BinSource[] }> {
  const magic = new DataView(await file.slice(0, 12).arrayBuffer());
  if (file.size >= 12 && magic.getUint32(0, true) === GLB_MAGIC) return openGlb(file);
  let json: GltfJson;
  try {
    json = JSON.parse(await file.text()) as GltfJson;
  } catch {
    throw new UserError(`${file.name} is not a GLB or glTF Kiln can thin.`);
  }
  const bins: BinSource[] = [];
  for (const buffer of json.buffers ?? []) {
    if (!buffer.uri) throw new UserError(`${file.name} is missing its geometry buffer.`);
    if (buffer.uri.startsWith("data:")) {
      bins.push({ file: fileFromDataUri(buffer.uri, "buffer.bin"), offset: 0 });
      continue;
    }
    const match = findResource(resources, buffer.uri);
    if (!match) throw new UserError(`${file.name} needs ${buffer.uri}. Drop that file beside the glTF.`);
    bins.push({ file: match, offset: 0 });
  }
  return { json, bins };
}

async function openGlb(file: File): Promise<{ json: GltfJson; bins: BinSource[] }> {
  const head = new DataView(await file.slice(0, 12).arrayBuffer());
  const length = Math.min(head.getUint32(8, true), file.size);
  let offset = 12;
  let json: GltfJson | null = null;
  let binOffset = -1;
  while (offset + 8 <= length) {
    const chunk = new DataView(await file.slice(offset, offset + 8).arrayBuffer());
    const chunkLength = chunk.getUint32(0, true);
    const chunkType = chunk.getUint32(4, true);
    const start = offset + 8;
    if (chunkType === CHUNK_JSON && !json) {
      const bytes = new Uint8Array(await file.slice(start, start + chunkLength).arrayBuffer());
      const text = new TextDecoder().decode(bytes).replace(/\0+$/g, "").trim();
      json = JSON.parse(text) as GltfJson;
    } else if (chunkType === CHUNK_BIN && binOffset < 0) {
      binOffset = start;
    }
    offset = start + chunkLength;
  }
  if (!json || binOffset < 0) throw new UserError(`${file.name} is missing the geometry inside the GLB.`);
  return { json, bins: [{ file, offset: binOffset }] };
}

function assertDecodable(file: File, json: GltfJson) {
  const extensions = [...(json.extensionsRequired ?? []), ...(json.extensionsUsed ?? [])];
  if (extensions.some((name) => name === "KHR_draco_mesh_compression" || name === "EXT_meshopt_compression")) {
    throw new UserError(
      `${file.name} is compressed with Draco or meshopt, so it can’t be thinned while loading. Re-export an uncompressed GLB, or an OBJ, and set Decimate large scans to 1 million.`,
    );
  }
  for (const mesh of json.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      if (prim.extensions?.KHR_draco_mesh_compression || prim.extensions?.EXT_meshopt_compression) {
        throw new UserError(
          `${file.name} is compressed with Draco or meshopt, so it can’t be thinned while loading. Re-export an uncompressed GLB, or an OBJ, and set Decimate large scans to 1 million.`,
        );
      }
    }
  }
}

function meshInstances(json: GltfJson): Array<{ mesh: number; matrix: Matrix4 }> {
  const nodes = json.nodes ?? [];
  const found: Array<{ mesh: number; matrix: Matrix4 }> = [];
  const visit = (index: number, parent: Matrix4) => {
    const node = nodes[index];
    if (!node) return;
    const world = parent.clone().multiply(nodeMatrix(node));
    if (node.mesh != null) found.push({ mesh: node.mesh, matrix: world });
    for (const child of node.children ?? []) visit(child, world);
  };
  const scene = json.scenes?.[json.scene ?? 0];
  const roots = scene?.nodes?.length ? scene.nodes : nodes.map((_, index) => index);
  for (const index of roots) visit(index, new Matrix4());
  if (found.length === 0) {
    for (let mesh = 0; mesh < (json.meshes?.length ?? 0); mesh += 1) found.push({ mesh, matrix: new Matrix4() });
  }
  return found;
}

function nodeMatrix(node: GltfNode) {
  const matrix = new Matrix4();
  if (node.matrix && node.matrix.length >= 16) return matrix.fromArray(node.matrix);
  const translation = new Vector3().fromArray(node.translation ?? [0, 0, 0]);
  const rotation = new Quaternion().fromArray(node.rotation ?? [0, 0, 0, 1]);
  const scale = new Vector3().fromArray(node.scale ?? [1, 1, 1]);
  return matrix.compose(translation, rotation, scale);
}

async function loadPrimitives(
  doc: { json: GltfJson; bins: BinSource[] },
  instances: Array<{ mesh: number; matrix: Matrix4 }>,
  onRatio: (ratio: number) => void,
): Promise<LoadedPrim[]> {
  let verts = 0;
  for (const instance of instances) {
    const mesh = doc.json.meshes?.[instance.mesh];
    for (const prim of mesh?.primitives ?? []) {
      if (prim.mode != null && prim.mode !== 4) continue;
      const accessor = doc.json.accessors?.[prim.attributes?.POSITION ?? -1];
      verts += accessor?.count ?? 0;
    }
  }
  if (verts > hostLimits().maxVerts) {
    throw new UserError(
      `This model has about ${formatCount(verts)} vertices. That is too dense to thin here. Load the original scans and use Save for web, or decimate them in the scanner.`,
    );
  }
  const prims: LoadedPrim[] = [];
  let seen = 0;
  for (const instance of instances) {
    const mesh = doc.json.meshes?.[instance.mesh];
    for (const prim of mesh?.primitives ?? []) {
      if (prim.mode != null && prim.mode !== 4) continue;
      const positionIndex = prim.attributes?.POSITION;
      if (positionIndex == null) continue;
      const positions = await readFloatAccessor(doc, positionIndex, 3);
      const uvIndex = prim.attributes?.TEXCOORD_0;
      const uvs = uvIndex == null ? null : await readFloatAccessor(doc, uvIndex, 2);
      const indices = prim.indices == null ? null : await readIndexAccessor(doc, prim.indices);
      prims.push({ material: prim.material ?? 0, positions, uvs, indices, matrix: instance.matrix });
      seen += 1;
      onRatio(instances.length > 0 ? Math.min(seen / Math.max(instances.length, 1), 0.99) : 1);
    }
  }
  onRatio(1);
  return prims;
}

function surveyPositions(prims: LoadedPrim[]) {
  let triangles = 0;
  let maxAbs = 0;
  const samples: Anchor[] = [];
  let sampleStep = 1;
  const point = new Vector3();
  for (const prim of prims) {
    const count = prim.indices ? prim.indices.length : prim.positions.length / 3;
    triangles += Math.floor(count / 3);
    const verts = prim.positions.length / 3;
    for (let index = 0; index < verts; index += sampleStep) {
      point.fromArray(prim.positions, index * 3).applyMatrix4(prim.matrix);
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || !Number.isFinite(point.z)) continue;
      maxAbs = Math.max(maxAbs, Math.abs(point.x), Math.abs(point.y), Math.abs(point.z));
      samples.push({ x: point.x, y: point.y, z: point.z });
      if (samples.length >= 80) {
        sampleStep *= 2;
        const kept = samples.filter((_, item) => item % 2 === 0);
        samples.length = 0;
        samples.push(...kept);
      }
    }
  }
  const min = { x: Infinity, y: Infinity, z: Infinity };
  const max = { x: -Infinity, y: -Infinity, z: -Infinity };
  const guess = medianOf(samples);
  for (const sample of samples) {
    if (Math.max(Math.abs(sample.x - guess.x), Math.abs(sample.y - guess.y), Math.abs(sample.z - guess.z)) > OUTLIER_METERS) continue;
    min.x = Math.min(min.x, sample.x);
    min.y = Math.min(min.y, sample.y);
    min.z = Math.min(min.z, sample.z);
    max.x = Math.max(max.x, sample.x);
    max.y = Math.max(max.y, sample.y);
    max.z = Math.max(max.z, sample.z);
  }
  if (!Number.isFinite(min.x)) {
    min.x = min.y = min.z = 0;
    max.x = max.y = max.z = 0;
  }
  return { triangles, samples, maxAbs, min, max };
}

async function weldPrimitives(
  prims: LoadedPrim[],
  shift: Anchor | null,
  cell: number,
  onRatio: (ratio: number) => void,
) {
  const welder = new Welder(cell, prims.some((prim) => prim.uvs != null));
  const buckets = new Map<number, IndexBuf>();
  const order: number[] = [];
  const point = new Vector3();
  let done = 0;
  let total = 0;
  for (const prim of prims) total += prim.indices ? Math.floor(prim.indices.length / 3) : Math.floor(prim.positions.length / 9);
  let lastYield = performance.now();
  for (const prim of prims) {
    const triangles = prim.indices ? Math.floor(prim.indices.length / 3) : Math.floor(prim.positions.length / 9);
    for (let tri = 0; tri < triangles; tri += 1) {
      const corners: number[] = [];
      for (let corner = 0; corner < 3; corner += 1) {
        const vertex = prim.indices ? prim.indices[tri * 3 + corner] ?? -1 : tri * 3 + corner;
        const slot = vertex * 3;
        if (slot < 0 || slot + 2 >= prim.positions.length) {
          corners.length = 0;
          break;
        }
        point.set(prim.positions[slot] ?? NaN, prim.positions[slot + 1] ?? NaN, prim.positions[slot + 2] ?? NaN);
        point.applyMatrix4(prim.matrix);
        if (shift) {
          point.x -= shift.x;
          point.y -= shift.y;
          point.z -= shift.z;
        }
        if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || !Number.isFinite(point.z)) {
          corners.length = 0;
          break;
        }
        if (Math.abs(point.x) > OUTLIER_METERS || Math.abs(point.y) > OUTLIER_METERS || Math.abs(point.z) > OUTLIER_METERS) {
          corners.length = 0;
          break;
        }
        const uvSlot = vertex * 2;
        const u = prim.uvs && uvSlot + 1 < prim.uvs.length ? (prim.uvs[uvSlot] ?? 0) : 0;
        const v = prim.uvs && uvSlot + 1 < prim.uvs.length ? (prim.uvs[uvSlot + 1] ?? 0) : 0;
        corners.push(welder.add(point.x, point.y, point.z, u, v));
      }
      done += 1;
      if (corners.length < 3) continue;
      const [a, b, c] = corners;
      if (a === undefined || b === undefined || c === undefined || a === b || b === c || a === c) continue;
      let bucket = buckets.get(prim.material);
      if (!bucket) {
        bucket = new IndexBuf();
        buckets.set(prim.material, bucket);
        order.push(prim.material);
      }
      bucket.push(a, b, c);
      if (performance.now() - lastYield > 200) {
        onRatio(total > 0 ? done / total : 1);
        await new Promise((resolve) => setTimeout(resolve, 0));
        lastYield = performance.now();
      }
    }
  }
  if (welder.count < 3 || order.length === 0) {
    throw new UserError("Decimation kept no surface. Try a higher triangle target.");
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(welder.positions, 3));
  if (welder.hasUv) geometry.setAttribute("uv", new Float32BufferAttribute(welder.uvs, 2));
  const index = new IndexBuf();
  for (const material of order) {
    const bucket = buckets.get(material);
    if (!bucket || bucket.count < 3) continue;
    const start = index.count;
    index.append(bucket);
    geometry.addGroup(start, index.count - start, order.indexOf(material));
  }
  if (index.count < 3) throw new UserError("Decimation kept no triangles. Try a higher triangle target.");
  geometry.setIndex(new Uint32BufferAttribute(index.toArray(), 1));
  geometry.computeVertexNormals();
  onRatio(1);
  return { geometry, order };
}

async function materialsFor(
  doc: { json: GltfJson; bins: BinSource[] },
  order: number[],
  file: File,
  resources: File[],
  notes: string[],
) {
  const images = new Map<number, { mime: string; bytes: Uint8Array } | null>();
  const materials: MeshStandardMaterial[] = [];
  for (const index of order) {
    const source = doc.json.materials?.[index];
    const color = source?.pbrMetallicRoughness?.baseColorFactor;
    const material = new MeshStandardMaterial({
      name: source?.name || `material_${index}`,
      color: color && color.length >= 3 ? ((color[0] ?? 1) * 255 << 16) | ((color[1] ?? 1) * 255 << 8) | ((color[2] ?? 1) * 255) : 0xc8c1b6,
      roughness: 0.84,
      metalness: 0,
      side: DoubleSide,
    });
    const imageIndex = imageFor(doc.json, source);
    if (imageIndex != null) {
      if (!images.has(imageIndex)) images.set(imageIndex, await imageBytes(doc, imageIndex, resources));
      const raw = images.get(imageIndex);
      if (raw) {
        material.userData.kilnImage = raw;
        const map = await textureFromBytes(raw, file, notes);
        if (map) material.map = map;
      }
    }
    materials.push(material);
  }
  if (materials.length === 0) {
    materials.push(new MeshStandardMaterial({ name: "kiln-default", color: 0xc8c1b6, roughness: 0.84, metalness: 0 }));
  }
  return materials;
}

function imageFor(json: GltfJson, material: GltfMaterial | undefined) {
  const textureIndex = material?.pbrMetallicRoughness?.baseColorTexture?.index;
  if (textureIndex == null) return null;
  const source = json.textures?.[textureIndex]?.source;
  return source ?? null;
}

async function imageBytes(
  doc: { json: GltfJson; bins: BinSource[] },
  imageIndex: number,
  resources: File[],
): Promise<{ mime: string; bytes: Uint8Array } | null> {
  const image = doc.json.images?.[imageIndex];
  if (!image) return null;
  if (image.bufferView != null) {
    const bytes = await readViewBytes(doc, image.bufferView);
    return { mime: image.mimeType || sniffMime(bytes) || "image/png", bytes };
  }
  if (!image.uri) return null;
  if (image.uri.startsWith("data:")) {
    const file = fileFromDataUri(image.uri, "texture");
    return { mime: file.type || "image/png", bytes: new Uint8Array(await file.arrayBuffer()) };
  }
  const match = findResource(resources, image.uri);
  if (!match) return null;
  return { mime: match.type || "image/png", bytes: new Uint8Array(await match.arrayBuffer()) };
}

async function textureFromBytes(
  raw: { mime: string; bytes: Uint8Array },
  file: File,
  notes: string[],
) {
  if (typeof createImageBitmap !== "function") return null;
  try {
    const copy = new Uint8Array(raw.bytes.byteLength);
    copy.set(raw.bytes);
    const blob = new Blob([copy.buffer], { type: raw.mime });
    const bitmap = await createImageBitmap(blob);
    const longest = Math.max(bitmap.width, bitmap.height);
    let source: CanvasImageSource = bitmap;
    if (longest > TEXTURE_CAP) {
      const scale = TEXTURE_CAP / longest;
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const sized = await createImageBitmap(bitmap, { resizeWidth: width, resizeHeight: height, resizeQuality: "medium" });
      bitmap.close();
      source = sized;
      notes.push(`Capped the texture at ${TEXTURE_CAP}px so a ${formatBytes(file.size)} model could load.`);
    }
    const texture = new Texture(source);
    texture.colorSpace = SRGBColorSpace;
    texture.flipY = false;
    texture.needsUpdate = true;
    return texture;
  } catch {
    notes.push(`Could not read a texture in ${file.name}. The mesh still loads.`);
    return null;
  }
}

async function readFloatAccessor(doc: { json: GltfJson; bins: BinSource[] }, index: number, components: number) {
  const accessor = doc.json.accessors?.[index];
  if (!accessor || accessor.sparse) throw new UserError("This model uses a packed layout Kiln can’t thin. Re-export an uncompressed GLB or an OBJ.");
  if (accessor.type !== (components === 3 ? "VEC3" : "VEC2") || accessor.componentType !== 5126) {
    throw new UserError("This model uses a packed layout Kiln can’t thin. Re-export an uncompressed GLB or an OBJ.");
  }
  const view = await accessorView(doc, accessor);
  const count = accessor.count ?? 0;
  const stride = view.stride || components * 4;
  const out = new Float32Array(count * components);
  for (let item = 0; item < count; item += 1) {
    const base = item * stride;
    for (let component = 0; component < components; component += 1) {
      out[item * components + component] = view.view.getFloat32(base + component * 4, true);
    }
  }
  return out;
}

async function readIndexAccessor(doc: { json: GltfJson; bins: BinSource[] }, index: number) {
  const accessor = doc.json.accessors?.[index];
  if (!accessor || accessor.sparse || accessor.type !== "SCALAR") {
    throw new UserError("This model uses a packed layout Kiln can’t thin. Re-export an uncompressed GLB or an OBJ.");
  }
  const view = await accessorView(doc, accessor);
  const count = accessor.count ?? 0;
  const width = accessor.componentType === 5125 ? 4 : accessor.componentType === 5123 ? 2 : accessor.componentType === 5121 ? 1 : 0;
  if (!width) throw new UserError("This model uses a packed layout Kiln can’t thin. Re-export an uncompressed GLB or an OBJ.");
  const stride = view.stride || width;
  const out = new Uint32Array(count);
  for (let item = 0; item < count; item += 1) {
    const base = item * stride;
    if (width === 4) out[item] = view.view.getUint32(base, true);
    else if (width === 2) out[item] = view.view.getUint16(base, true);
    else out[item] = view.view.getUint8(base);
  }
  return out;
}

async function accessorView(doc: { json: GltfJson; bins: BinSource[] }, accessor: GltfAccessor) {
  if (accessor.bufferView == null) throw new UserError("This model uses a packed layout Kiln can’t thin. Re-export an uncompressed GLB or an OBJ.");
  const bufferView = doc.json.bufferViews?.[accessor.bufferView];
  if (!bufferView) throw new UserError("This model is missing part of its geometry.");
  const bytes = await readViewBytes(doc, accessor.bufferView);
  const offset = accessor.byteOffset ?? 0;
  return { view: new DataView(bytes.buffer, bytes.byteOffset + offset, bytes.byteLength - offset), stride: bufferView.byteStride ?? 0 };
}

async function readViewBytes(doc: { json: GltfJson; bins: BinSource[] }, index: number) {
  const bufferView = doc.json.bufferViews?.[index];
  if (!bufferView) throw new UserError("This model is missing part of its geometry.");
  const source = doc.bins[bufferView.buffer ?? 0];
  if (!source) throw new UserError("This model is missing its geometry buffer.");
  const start = source.offset + (bufferView.byteOffset ?? 0);
  const length = bufferView.byteLength ?? 0;
  return new Uint8Array(await source.file.slice(start, start + length).arrayBuffer());
}

function findResource(resources: File[], uri: string) {
  const base = decodeURIComponent(uri.split("?")[0]?.split("/").pop() ?? uri).toLowerCase();
  return resources.find((resource) => resource.name.toLowerCase() === base) ?? null;
}

function fileFromDataUri(uri: string, name: string) {
  const comma = uri.indexOf(",");
  const meta = uri.slice(0, Math.max(comma, 0));
  const data = uri.slice(comma + 1);
  const mime = /data:(.*?);/.exec(meta)?.[1] || "application/octet-stream";
  const bytes = meta.includes("base64") ? Uint8Array.from(atob(data), (char) => char.charCodeAt(0)) : new TextEncoder().encode(decodeURIComponent(data));
  return new File([bytes], name, { type: mime });
}

function sniffMime(bytes: Uint8Array) {
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (bytes[0] === 0x52 && bytes[1] === 0x49) return "image/webp";
  return "";
}

function moved(point: Anchor, shift: Anchor | null): Anchor {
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

function chooseCell(min: Anchor, max: Anchor, faceCount: number, targetTriangles: number) {
  const dx = Math.max(max.x - min.x, 1e-4);
  const dy = Math.max(max.y - min.y, 1e-4);
  const dz = Math.max(max.z - min.z, 1e-4);
  const diagonal = Math.hypot(dx, dy, dz);
  if (!(faceCount > targetTriangles)) return Math.max(diagonal / 20000, 1e-6);
  const spacing = diagonal / Math.max(Math.sqrt(faceCount), 1);
  const cell = spacing * Math.sqrt(faceCount / targetTriangles) * 0.9;
  return Math.min(Math.max(cell, diagonal / 8192), diagonal / 6);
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
    const key = pack(Math.round(x / cell), Math.round(y / cell), Math.round(z / cell), this.useUv ? Math.round(u / UV_CELL) : 0, this.useUv ? Math.round(v / UV_CELL) : 0);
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

function pack(qx: number, qy: number, qz: number, qu: number, qv: number): bigint {
  const bias = 1 << 26;
  const mask = (1n << 27n) - 1n;
  const part = (value: number, shift: bigint) => (BigInt(value + bias) & mask) << shift;
  return part(qx, 0n) | part(qy, 27n) | part(qz, 54n) | part(qu, 81n) | part(qv, 108n);
}
