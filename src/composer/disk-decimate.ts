import { BufferGeometry, Mesh, MeshStandardMaterial, Object3D } from "three";
import { decimateGltfBundle } from "./decimate-gltf.ts";
import { UserError, formatBytes, formatCount } from "./format.ts";
import { compressGlb } from "./meshopt-glb.ts";
import type { ProgressUpdate } from "./types.ts";

const WEB_TRIANGLES = 1_000_000;

export async function decimatedWebGlb(
  file: File,
  onProgress: (progress: ProgressUpdate) => void,
  targetTriangles = WEB_TRIANGLES,
): Promise<{ bytes: Uint8Array; triangles: number; notes: string[] }> {
  const result = await decimateGltfBundle(file, [], targetTriangles, onProgress);
  onProgress({ title: "Writing the web GLB…", detail: "Meshopt compresses the thinned geometry.", progress: 0.92 });
  const plain = meshToGlb(result.object);
  const packed = await compressGlb(plain);
  const notes = [...result.notes];
  if (packed.compressedViews > 0) notes.push("Meshopt compressed the thinned geometry.");
  notes.push(`Wrote ${formatBytes(packed.buffer.byteLength)} without changing the archive.`);
  return { bytes: new Uint8Array(packed.buffer), triangles: result.triangles, notes };
}

function meshToGlb(root: Object3D): ArrayBuffer {
  const meshes: Mesh[] = [];
  root.traverse((child) => {
    if ((child as Mesh).isMesh) meshes.push(child as Mesh);
  });
  const mesh = meshes[0];
  if (!mesh) throw new UserError("Decimation kept no mesh to write.");
  const geometry = mesh.geometry as BufferGeometry;
  const position = geometry.getAttribute("position");
  const index = geometry.getIndex();
  if (!position || !index) throw new UserError("Decimation kept no triangles to write.");
  const normal = geometry.getAttribute("normal");
  const uv = geometry.getAttribute("uv");
  const materials = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).filter(
    (material): material is MeshStandardMaterial => material instanceof MeshStandardMaterial,
  );
  const groups = geometry.groups.length > 0 ? geometry.groups : [{ start: 0, count: index.count, materialIndex: 0 }];
  const indexArray = index.array as Uint32Array;

  const binParts: Uint8Array[] = [];
  let cursor = 0;
  const views: Array<{ byteOffset: number; byteLength: number; byteStride?: number; target?: number }> = [];
  const push = (data: Uint8Array, stride?: number, target?: number) => {
    const pad = (4 - (cursor % 4)) % 4;
    if (pad) {
      binParts.push(new Uint8Array(pad));
      cursor += pad;
    }
    const byteOffset = cursor;
    binParts.push(data);
    cursor += data.byteLength;
    views.push({ byteOffset, byteLength: data.byteLength, byteStride: stride, target });
    return views.length - 1;
  };
  const copyAttr = (array: ArrayLike<number>, count: number, itemSize: number) => {
    const out = new Float32Array(count * itemSize);
    for (let i = 0; i < out.length; i += 1) out[i] = array[i] ?? 0;
    return new Uint8Array(out.buffer);
  };

  const positionView = push(copyAttr(position.array, position.count, 3), 12, 34962);
  const normalView = normal ? push(copyAttr(normal.array, normal.count, 3), 12, 34962) : -1;
  const uvView = uv ? push(copyAttr(uv.array, uv.count, 2), 8, 34962) : -1;

  const accessors: Array<Record<string, unknown>> = [];
  const positionAccessor = accessors.length;
  accessors.push({
    bufferView: positionView,
    componentType: 5126,
    count: position.count,
    type: "VEC3",
    min: bounds(position.array, position.count, 3).min,
    max: bounds(position.array, position.count, 3).max,
  });
  let normalAccessor = -1;
  if (normalView >= 0 && normal) {
    normalAccessor = accessors.length;
    accessors.push({ bufferView: normalView, componentType: 5126, count: normal.count, type: "VEC3" });
  }
  let uvAccessor = -1;
  if (uvView >= 0 && uv) {
    uvAccessor = accessors.length;
    accessors.push({ bufferView: uvView, componentType: 5126, count: uv.count, type: "VEC2" });
  }

  const images: Array<Record<string, unknown>> = [];
  const textures: Array<Record<string, unknown>> = [];
  const imageOf = new Map<{ mime: string; bytes: Uint8Array }, number>();
  const gltfMaterials = materials.map((material) => {
    const raw = material.userData.kilnImage as { mime: string; bytes: Uint8Array } | undefined;
    const factor = [material.color.r, material.color.g, material.color.b, 1];
    const pbr: Record<string, unknown> = { baseColorFactor: factor, metallicFactor: 0, roughnessFactor: material.roughness };
    if (raw?.bytes?.byteLength) {
      let imageIndex = imageOf.get(raw);
      if (imageIndex == null) {
        const view = push(raw.bytes);
        imageIndex = images.length;
        images.push({ mimeType: raw.mime || "image/png", bufferView: view });
        textures.push({ source: imageIndex, sampler: 0 });
        imageOf.set(raw, imageIndex);
      }
      pbr.baseColorTexture = { index: imageOf.get(raw) };
    }
    return { name: material.name || "material", pbrMetallicRoughness: pbr, doubleSided: true };
  });
  if (gltfMaterials.length === 0) gltfMaterials.push({ name: "kiln-default", pbrMetallicRoughness: { baseColorFactor: [0.78, 0.76, 0.71, 1], metallicFactor: 0, roughnessFactor: 0.84 }, doubleSided: true });

  const primitives = groups.flatMap((group) => {
    if (group.count < 3) return [];
    const slice = indexArray.slice(group.start, group.start + group.count);
    const indexView = push(new Uint8Array(slice.buffer), 4, 34963);
    const indexAccessor = accessors.length;
    accessors.push({ bufferView: indexView, componentType: 5125, count: slice.length, type: "SCALAR" });
    const attributes: Record<string, number> = { POSITION: positionAccessor };
    if (normalAccessor >= 0) attributes.NORMAL = normalAccessor;
    if (uvAccessor >= 0) attributes.TEXCOORD_0 = uvAccessor;
    return [{ attributes, indices: indexAccessor, material: group.materialIndex ?? 0, mode: 4 }];
  });
  if (primitives.length === 0) throw new UserError("Decimation kept no triangles to write.");

  const bin = new Uint8Array(cursor);
  let offset = 0;
  for (const part of binParts) {
    bin.set(part, offset);
    offset += part.byteLength;
  }
  const json = {
    asset: { version: "2.0", generator: "Kiln disk decimate" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: mesh.name || "scan", mesh: 0 }],
    meshes: [{ name: mesh.name || "scan", primitives }],
    materials: gltfMaterials,
    ...(images.length > 0 ? { images, textures, samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }] } : {}),
    accessors,
    bufferViews: views.map((view) => ({
      buffer: 0,
      byteOffset: view.byteOffset,
      byteLength: view.byteLength,
      ...(view.byteStride ? { byteStride: view.byteStride } : {}),
      ...(view.target ? { target: view.target } : {}),
    })),
    buffers: [{ byteLength: bin.byteLength }],
  };
  return encodeGlb(json, bin);
}

function bounds(array: ArrayLike<number>, count: number, size: number) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let vertex = 0; vertex < count; vertex += 1) {
    for (let axis = 0; axis < size; axis += 1) {
      const value = array[vertex * size + axis] ?? 0;
      min[axis] = Math.min(min[axis] ?? 0, value);
      max[axis] = Math.max(max[axis] ?? 0, value);
    }
  }
  return { min: min.slice(0, size), max: max.slice(0, size) };
}

function encodeGlb(json: unknown, bin: Uint8Array) {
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
  view.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20);
  out.fill(0x20, 20 + jsonBytes.length, 20 + jsonBytes.length + jsonPad);
  const binHeader = 20 + jsonBytes.length + jsonPad;
  view.setUint32(binHeader, bin.byteLength + binPad, true);
  view.setUint32(binHeader + 4, 0x004e4942, true);
  out.set(bin, binHeader + 8);
  return out.buffer;
}

export function formatDiskResult(name: string, triangles: number, bytes: number) {
  return `Thinned ${name} to ${formatCount(triangles)} triangles and wrote ${formatBytes(bytes)}. The archive was not changed, and the view never loaded it.`;
}
