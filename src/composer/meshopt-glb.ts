import { MeshoptEncoder } from "meshoptimizer/encoder";

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

type GltfJson = {
  extensionsUsed?: string[];
  extensionsRequired?: string[];
  buffers?: Array<{ byteLength?: number; uri?: string }>;
  bufferViews?: GltfView[];
  accessors?: GltfAccessor[];
  images?: Array<{ bufferView?: number }>;
  meshes?: Array<{ primitives?: Array<{ indices?: number }> }>;
};

type GltfView = {
  buffer?: number;
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
  target?: number;
  extensions?: Record<string, unknown>;
};

type GltfAccessor = {
  bufferView?: number;
  componentType?: number;
  type?: string;
  count?: number;
};

type PackedView = {
  bytes: Uint8Array;
  compressed: boolean;
  stride: number;
  count: number;
  mode: "ATTRIBUTES" | "TRIANGLES" | "INDICES";
};

export async function compressGlb(glb: ArrayBuffer): Promise<{ buffer: ArrayBuffer; compressedViews: number }> {
  if (!MeshoptEncoder.supported) return { buffer: glb, compressedViews: 0 };
  await MeshoptEncoder.ready;
  const parsed = readGlb(glb);
  if (!parsed) return { buffer: glb, compressedViews: 0 };
  const { json, bin } = parsed;
  const views = json.bufferViews ?? [];
  if (views.length === 0) return { buffer: glb, compressedViews: 0 };

  const skip = imageViews(json);
  const indexSet = indexAccessors(json);
  const packed: PackedView[] = [];
  let compressedViews = 0;

  for (let index = 0; index < views.length; index += 1) {
    const view = views[index];
    if (!view) continue;
    const start = view.byteOffset ?? 0;
    const source = bin.subarray(start, start + view.byteLength);
    const plan = skip.has(index) ? null : planView(json, index, view, indexSet);
    if (!plan) {
      packed.push({ bytes: source, compressed: false, stride: 0, count: 0, mode: "ATTRIBUTES" });
      continue;
    }
    try {
      const encoded = MeshoptEncoder.encodeGltfBuffer(source.subarray(0, plan.count * plan.stride), plan.count, plan.stride, plan.mode);
      if (encoded.byteLength + 32 < source.byteLength) {
        packed.push({ bytes: encoded, compressed: true, stride: plan.stride, count: plan.count, mode: plan.mode });
        compressedViews += 1;
        continue;
      }
    } catch {
      // Keep this view uncompressed.
    }
    packed.push({ bytes: source, compressed: false, stride: 0, count: 0, mode: "ATTRIBUTES" });
  }

  if (compressedViews === 0) return { buffer: glb, compressedViews: 0 };

  const chunks: Uint8Array[] = [];
  let offset = 0;
  packed.forEach((item, index) => {
    const view = views[index];
    if (!view) return;
    const aligned = pad4(item.bytes);
    if (item.compressed) {
      view.byteOffset = offset;
      view.byteLength = item.bytes.byteLength;
      view.byteStride = item.stride;
      view.extensions = {
        ...(view.extensions ?? {}),
        EXT_meshopt_compression: {
          buffer: view.buffer ?? 0,
          byteOffset: offset,
          byteLength: item.bytes.byteLength,
          byteStride: item.stride,
          count: item.count,
          mode: item.mode,
        },
      };
    } else {
      view.byteOffset = offset;
      view.byteLength = item.bytes.byteLength;
    }
    chunks.push(aligned);
    offset += aligned.byteLength;
  });

  const binOut = new Uint8Array(offset);
  let cursor = 0;
  for (const chunk of chunks) {
    binOut.set(chunk, cursor);
    cursor += chunk.byteLength;
  }
  if (json.buffers?.[0]) json.buffers[0].byteLength = binOut.byteLength;
  json.extensionsUsed = unique([...(json.extensionsUsed ?? []), "EXT_meshopt_compression"]);
  json.extensionsRequired = unique([...(json.extensionsRequired ?? []), "EXT_meshopt_compression"]);
  return { buffer: writeGlb(json, binOut), compressedViews };
}

function planView(
  json: GltfJson,
  index: number,
  view: GltfView,
  indices: Set<number>,
): { stride: number; count: number; mode: "ATTRIBUTES" | "TRIANGLES" | "INDICES" } | null {
  const users = (json.accessors ?? []).filter((accessor) => accessor.bufferView === index);
  if (users.length === 0 || view.byteLength <= 0) return null;
  const onlyIndices = users.every((accessor) => indices.has(accessorIndex(json, accessor)));
  if (onlyIndices) {
    const stride = view.byteStride || componentBytes(users[0]?.componentType);
    if (stride !== 2 && stride !== 4) return null;
    if (view.byteLength % stride !== 0) return null;
    const count = view.byteLength / stride;
    return { stride, count, mode: count % 3 === 0 ? "TRIANGLES" : "INDICES" };
  }
  if (users.some((accessor) => indices.has(accessorIndex(json, accessor)))) return null;
  const stride = view.byteStride || singleStride(users[0]);
  if (!stride || stride % 4 !== 0 || stride > 256) return null;
  if (view.byteLength % stride !== 0) return null;
  return { stride, count: view.byteLength / stride, mode: "ATTRIBUTES" };
}

function accessorIndex(json: GltfJson, accessor: GltfAccessor) {
  return json.accessors?.indexOf(accessor) ?? -1;
}

function singleStride(accessor: GltfAccessor | undefined) {
  if (!accessor) return 0;
  const components = typeCount(accessor.type);
  const width = componentBytes(accessor.componentType);
  if (!components || !width) return 0;
  return components * width;
}

function imageViews(json: GltfJson) {
  const views = new Set<number>();
  for (const image of json.images ?? []) {
    if (image.bufferView != null) views.add(image.bufferView);
  }
  return views;
}

function indexAccessors(json: GltfJson) {
  const views = new Set<number>();
  for (const mesh of json.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      if (prim.indices != null) views.add(prim.indices);
    }
  }
  return views;
}

function componentBytes(type: number | undefined) {
  if (type === 5120 || type === 5121) return 1;
  if (type === 5122 || type === 5123) return 2;
  if (type === 5125 || type === 5126) return 4;
  return 0;
}

function typeCount(type: string | undefined) {
  if (type === "SCALAR") return 1;
  if (type === "VEC2") return 2;
  if (type === "VEC3") return 3;
  if (type === "VEC4") return 4;
  if (type === "MAT4") return 16;
  return 0;
}

function unique(values: string[]) {
  return [...new Set(values)];
}

function pad4(bytes: Uint8Array) {
  const extra = (4 - (bytes.byteLength % 4)) % 4;
  if (extra === 0) return bytes;
  const padded = new Uint8Array(bytes.byteLength + extra);
  padded.set(bytes, 0);
  return padded;
}

function readGlb(glb: ArrayBuffer): { json: GltfJson; bin: Uint8Array } | null {
  if (glb.byteLength < 20) return null;
  const view = new DataView(glb);
  if (view.getUint32(0, true) !== GLB_MAGIC) return null;
  const length = Math.min(view.getUint32(8, true), glb.byteLength);
  let offset = 12;
  let json: GltfJson | null = null;
  let bin: Uint8Array | null = null;
  while (offset + 8 <= length) {
    const chunkLength = view.getUint32(offset, true);
    const chunkType = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (chunkType === CHUNK_JSON && !json) {
      const text = new TextDecoder().decode(new Uint8Array(glb, start, chunkLength)).replace(/\0+$/g, "").trim();
      json = JSON.parse(text) as GltfJson;
    } else if (chunkType === CHUNK_BIN && !bin) {
      bin = new Uint8Array(glb, start, chunkLength);
    }
    offset = start + chunkLength;
  }
  if (!json || !bin) return null;
  return { json, bin };
}

function writeGlb(json: GltfJson, bin: Uint8Array) {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  const binPad = (4 - (bin.byteLength % 4)) % 4;
  const total = 12 + 8 + jsonBytes.length + jsonPad + 8 + bin.byteLength + binPad;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonBytes.length + jsonPad, true);
  view.setUint32(16, CHUNK_JSON, true);
  out.set(jsonBytes, 20);
  out.fill(0x20, 20 + jsonBytes.length, 20 + jsonBytes.length + jsonPad);
  const binHeader = 20 + jsonBytes.length + jsonPad;
  view.setUint32(binHeader, bin.byteLength + binPad, true);
  view.setUint32(binHeader + 4, CHUNK_BIN, true);
  out.set(bin, binHeader + 8);
  return out.buffer;
}
