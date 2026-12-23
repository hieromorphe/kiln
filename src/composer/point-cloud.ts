import {
  BufferAttribute,
  BufferGeometry,
  ClampToEdgeWrapping,
  Color,
  MirroredRepeatWrapping,
  Points,
  PointsMaterial,
  RepeatWrapping,
  SRGBColorSpace,
  Vector2,
  type Material,
  type Mesh,
  type Object3D,
  type Texture,
} from "three";
import { fitPointSize, isMesh, prepareGeometry, thinPoints } from "@/composer/materials";
import { formatCount } from "@/composer/format";
import type { ProgressUpdate } from "@/composer/types";

export const CLOUD_CAP = 4_000_000;

type Paint = Material & {
  color?: Color;
  map?: Texture | null;
  vertexColors?: boolean;
  opacity?: number;
  alphaTest?: number;
};

export type CloudSwap = {
  triangles: number;
  points: number;
  source: number;
  textured: boolean;
  detached: Mesh[];
  created: Points[];
};

export async function replaceMeshesWithPoints(
  root: Object3D,
  budget = CLOUD_CAP,
  onProgress?: (progress: ProgressUpdate) => void,
  signal?: AbortSignal,
): Promise<CloudSwap> {
  const meshes: Mesh[] = [];
  root.traverse((obj) => {
    if (isMesh(obj) && obj.geometry?.getAttribute("position") && obj.parent) meshes.push(obj);
  });
  const pace: Pace = { onProgress, signal, seen: 0, total: workOf(meshes) };
  onProgress?.({
    title: "Converting to a point cloud…",
    detail: pace.total > 0 ? `${formatCount(pace.total)} spots on the surface.` : "Reading the surface.",
    progress: 0.02,
  });
  if (pace.total > CHUNK) await pause();
  const samplers = new Map<string, Sampler | null>();
  const detached: Mesh[] = [];
  const created: Points[] = [];
  const pending: BufferGeometry[] = [];
  let triangles = 0;
  let available = 0;
  let textured = false;
  try {
    for (const mesh of meshes) {
      throwIfCancelled(signal);
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const built = materials.length > 1 ? await cloudFromSurface(mesh, samplers, budget, pace) : await cloudFromVertices(mesh, samplers, budget, pace);
      const count = built.geometry.getAttribute("position")?.count ?? 0;
      if (count <= 0) {
        built.geometry.dispose();
        continue;
      }
      pending.push(built.geometry);
      triangles += meshTriangles(mesh);
      available += built.available;
      if (built.geometry.userData.textured === true) textured = true;
      const photo = built.map;
      const cloud = new Points(built.geometry, pointMaterial(built.tint, photo, built.opacity, built.alphaTest));
      cloud.name = mesh.name;
      cloud.visible = mesh.visible;
      cloud.position.copy(mesh.position);
      cloud.quaternion.copy(mesh.quaternion);
      cloud.scale.copy(mesh.scale);
      created.push(cloud);
      detached.push(mesh);
    }
    throwIfCancelled(signal);
    onProgress?.({ title: "Converting to a point cloud…", detail: "Replacing the mesh.", progress: 0.96 });
    for (let i = 0; i < created.length; i += 1) {
      const cloud = created[i];
      const mesh = detached[i];
      if (!cloud || !mesh) continue;
      mesh.parent?.add(cloud);
    }
    const removing = new Set<Object3D>(detached);
    for (const cloud of created) {
      while (cloud.parent && removing.has(cloud.parent)) {
        const above = cloud.parent.parent;
        if (!above) break;
        above.attach(cloud);
      }
    }
    for (const mesh of detached) mesh.removeFromParent();
    const thinned = created.length > 0 ? thinPoints(root, budget) : { before: 0, after: 0 };
    if (created.length > 0) {
      fitPointSize(root);
      prepareGeometry(root);
    }
    return {
      triangles,
      points: thinned.after,
      source: Math.max(thinned.before, available),
      textured,
      detached,
      created,
    };
  } catch (err) {
    for (const cloud of created) {
      const material = cloud.material;
      if (!Array.isArray(material)) material.dispose();
    }
    for (const geometry of pending) geometry.dispose();
    throw err;
  }
}

function pointMaterial(tint: Color, map: Texture | null, opacity: number, alphaTest: number) {
  return new PointsMaterial({
    color: tint,
    map,
    size: 0.01,
    sizeAttenuation: true,
    vertexColors: !map,
    opacity,
    transparent: opacity < 1,
    alphaTest,
    depthWrite: true,
  });
}

const CHUNK = 24_000;

type Pace = {
  onProgress?: (progress: ProgressUpdate) => void;
  signal?: AbortSignal;
  seen: number;
  total: number;
};

function workOf(meshes: Mesh[]) {
  let total = 0;
  for (const mesh of meshes) {
    const position = mesh.geometry.getAttribute("position");
    if (!position) continue;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    if (materials.length > 1) total += meshTriangles(mesh);
    else total += position.count;
  }
  return total;
}

function throwIfCancelled(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException("cancelled", "AbortError");
}

function pause() {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

async function breathe(pace: Pace) {
  throwIfCancelled(pace.signal);
  const ratio = pace.total > 0 ? Math.min(1, pace.seen / pace.total) : 0;
  pace.onProgress?.({
    title: "Converting to a point cloud…",
    detail: pace.total > 0 ? `${formatCount(pace.seen)} of ${formatCount(pace.total)} sampled.` : "Sampling the surface.",
    progress: 0.04 + ratio * 0.9,
  });
  await pause();
}

function meshTriangles(mesh: Mesh) {
  const geometry = mesh.geometry;
  const position = geometry.getAttribute("position");
  if (!position) return 0;
  if (geometry.index) return Math.floor(geometry.index.count / 3);
  return Math.floor(position.count / 3);
}

async function cloudFromVertices(mesh: Mesh, samplers: Map<string, Sampler | null>, budget: number, pace: Pace) {
  const geometry = mesh.geometry;
  const position = geometry.getAttribute("position");
  const material = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as Paint;
  const uv = texcoord(geometry, material.map ?? null);
  const color = geometry.getAttribute("color");
  const tint = material.color ?? new Color(1, 1, 1);
  const photo = Boolean(material.map && uv);
  const sampler = !photo && material.map && uv ? samplerFor(material.map, samplers) : null;
  const useVertex = Boolean(color) && material.vertexColors !== false;
  const step = position.count > budget ? Math.ceil(position.count / budget) : 1;
  const kept = Math.ceil(position.count / step);
  const nextPos = new Float32Array(kept * 3);
  const nextUv = photo ? new Float32Array(kept * 2) : null;
  const nextCol = nextUv ? null : new Float32Array(kept * 3);
  const at = readComp(position);
  const atUv = uv ? readComp(uv) : null;
  const atColor = color ? readComp(color) : null;
  const used = referenced(geometry.getIndex(), position.count);
  let written = 0;
  let batch = 0;
  for (let i = 0; i < position.count && written < kept; i += step) {
    pace.seen += step;
    batch += 1;
    if (used && used[i] !== 1) {
      if (batch >= CHUNK) {
        batch = 0;
        await breathe(pace);
      }
      continue;
    }
    const x = at(i, 0);
    const y = at(i, 1);
    const z = at(i, 2);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      if (batch >= CHUNK) {
        batch = 0;
        await breathe(pace);
      }
      continue;
    }
    nextPos[written * 3] = x;
    nextPos[written * 3 + 1] = y;
    nextPos[written * 3 + 2] = z;
    if (nextUv && atUv) {
      nextUv[written * 2] = atUv(i, 0);
      nextUv[written * 2 + 1] = atUv(i, 1);
    } else if (nextCol) {
      let r = tint.r;
      let g = tint.g;
      let b = tint.b;
      if (sampler && atUv) {
        const sample = sampler(atUv(i, 0), atUv(i, 1));
        r *= sample[0];
        g *= sample[1];
        b *= sample[2];
      }
      if (useVertex && atColor && !(sampler && atUv)) {
        const cr = atColor(i, 0);
        const cg = color.itemSize > 1 ? atColor(i, 1) : cr;
        const cb = color.itemSize > 2 ? atColor(i, 2) : cr;
        r *= Number.isFinite(cr) ? cr : 1;
        g *= Number.isFinite(cg) ? cg : 1;
        b *= Number.isFinite(cb) ? cb : 1;
      }
      nextCol[written * 3] = r;
      nextCol[written * 3 + 1] = g;
      nextCol[written * 3 + 2] = b;
    }
    written += 1;
    if (batch >= CHUNK) {
      batch = 0;
      await breathe(pace);
    }
  }
  return {
    geometry: finishCloud(nextPos, nextCol, written, photo, nextUv),
    available: position.count,
    map: photo ? (material.map ?? null) : null,
    tint,
    opacity: material.opacity ?? 1,
    alphaTest: material.alphaTest ?? 0,
  };
}

async function cloudFromSurface(mesh: Mesh, samplers: Map<string, Sampler | null>, budget: number, pace: Pace) {
  const geometry = mesh.geometry;
  const position = geometry.getAttribute("position");
  const index = geometry.getIndex();
  const color = geometry.getAttribute("color");
  const triCount = index ? Math.floor(index.count / 3) : Math.floor(position.count / 3);
  const step = triCount > budget ? Math.ceil(triCount / budget) : 1;
  const kept = Math.ceil(triCount / step);
  const nextPos = new Float32Array(kept * 3);
  const nextCol = new Float32Array(kept * 3);
  const at = readComp(position);
  const atColor = color ? readComp(color) : null;
  const slot = index ? readComp(index) : null;
  const uvReaders = new Map<string, (index: number, component: number) => number>();
  let written = 0;
  let textured = false;
  let batch = 0;
  for (let tri = 0; tri < triCount && written < kept; tri += step) {
    const ia = slot ? slot(tri * 3, 0) : tri * 3;
    const ib = slot ? slot(tri * 3 + 1, 0) : tri * 3 + 1;
    const ic = slot ? slot(tri * 3 + 2, 0) : tri * 3 + 2;
    pace.seen += step;
    batch += 1;
    const ax = at(ia, 0);
    const ay = at(ia, 1);
    const az = at(ia, 2);
    const bx = at(ib, 0);
    const by = at(ib, 1);
    const bz = at(ib, 2);
    const cx = at(ic, 0);
    const cy = at(ic, 1);
    const cz = at(ic, 2);
    if (![ax, ay, az, bx, by, bz, cx, cy, cz].every(Number.isFinite)) {
      if (batch >= CHUNK) {
        batch = 0;
        await breathe(pace);
      }
      continue;
    }
    const material = materialAt(mesh, tri) as Paint;
    const tint = material.color ?? new Color(1, 1, 1);
    const uv = texcoord(geometry, material.map ?? null);
    const uvKey = uv ? ((uv as { uuid?: string }).uuid ?? "uv") : "";
    let atUv = uvKey ? uvReaders.get(uvKey) : null;
    if (uv && uvKey && !atUv) {
      atUv = readComp(uv);
      uvReaders.set(uvKey, atUv);
    }
    const sampler = material.map && atUv ? samplerFor(material.map, samplers) : null;
    if (sampler) textured = true;
    const useVertex = Boolean(color) && Boolean(material.vertexColors);
    let r = tint.r;
    let g = tint.g;
    let b = tint.b;
    if (sampler && atUv) {
      const sample = sampler((atUv(ia, 0) + atUv(ib, 0) + atUv(ic, 0)) / 3, (atUv(ia, 1) + atUv(ib, 1) + atUv(ic, 1)) / 3);
      r *= sample[0];
      g *= sample[1];
      b *= sample[2];
    } else if (useVertex && atColor && color) {
      const cr = (atColor(ia, 0) + atColor(ib, 0) + atColor(ic, 0)) / 3;
      const cg = color.itemSize > 1 ? (atColor(ia, 1) + atColor(ib, 1) + atColor(ic, 1)) / 3 : cr;
      const cb = color.itemSize > 2 ? (atColor(ia, 2) + atColor(ib, 2) + atColor(ic, 2)) / 3 : cr;
      r *= cr;
      g *= cg;
      b *= cb;
    }
    nextPos[written * 3] = (ax + bx + cx) / 3;
    nextPos[written * 3 + 1] = (ay + by + cy) / 3;
    nextPos[written * 3 + 2] = (az + bz + cz) / 3;
    nextCol[written * 3] = r;
    nextCol[written * 3 + 1] = g;
    nextCol[written * 3 + 2] = b;
    written += 1;
    if (batch >= CHUNK) {
      batch = 0;
      await breathe(pace);
    }
  }
  const first = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as Paint;
  return {
    geometry: finishCloud(nextPos, nextCol, written, textured),
    available: triCount,
    map: null,
    tint: first.color ?? new Color(1, 1, 1),
    opacity: first.opacity ?? 1,
    alphaTest: first.alphaTest ?? 0,
  };
}

function readComp(attribute: { itemSize: number; normalized: boolean; array?: ArrayLike<number>; getComponent: (index: number, component: number) => number; isInterleavedBufferAttribute?: boolean }) {
  const raw = attribute.array;
  if (raw && attribute.normalized !== true && attribute.isInterleavedBufferAttribute !== true) {
    const size = attribute.itemSize;
    return (index: number, component: number) => raw[index * size + component] ?? 0;
  }
  return (index: number, component: number) => attribute.getComponent(index, component);
}

function materialAt(mesh: Mesh, triangle: number): Material {
  const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  const groups = mesh.geometry.groups;
  if (materials.length <= 1 || groups.length === 0) return materials[0]!;
  const start = triangle * 3;
  for (const group of groups) {
    if (start >= group.start && start < group.start + group.count) return materials[group.materialIndex ?? 0] ?? materials[0]!;
  }
  return materials[0]!;
}

function finishCloud(position: Float32Array, color: Float32Array | null, written: number, textured: boolean, uv: Float32Array | null = null) {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(written === position.length / 3 ? position : position.slice(0, written * 3), 3));
  if (color) geometry.setAttribute("color", new BufferAttribute(written === color.length / 3 ? color : color.slice(0, written * 3), 3));
  if (uv) geometry.setAttribute("uv", new BufferAttribute(written === uv.length / 2 ? uv : uv.slice(0, written * 2), 2));
  geometry.userData.textured = textured;
  return geometry;
}

function referenced(index: { count: number; array?: ArrayLike<number>; itemSize: number; normalized: boolean; getComponent: (i: number, c: number) => number; isInterleavedBufferAttribute?: boolean } | null, count: number) {
  if (!index) return null;
  const used = new Uint8Array(count);
  const at = readComp(index);
  for (let i = 0; i < index.count; i += 1) {
    const vertex = at(i, 0);
    if (vertex >= 0 && vertex < count) used[vertex] = 1;
  }
  return used;
}

type Sampler = (u: number, v: number) => [number, number, number];

const uvTemp = new Vector2();

function texcoord(geometry: BufferGeometry, texture: Texture | null) {
  const channel = texture?.channel ?? 0;
  const named = geometry.getAttribute(channel > 0 ? `uv${channel}` : "uv");
  return named ?? geometry.getAttribute("uv");
}

/** Same UV math the mesh shader uses: transform, wrap, then flip. */
export function mapUv(u: number, v: number, texture: Texture): [number, number] {
  if (texture.matrixAutoUpdate) texture.updateMatrix();
  uvTemp.set(u, v).applyMatrix3(texture.matrix);
  let su = wrap(uvTemp.x, texture.wrapS);
  let sv = wrap(uvTemp.y, texture.wrapT);
  if (texture.flipY) sv = 1 - sv;
  return [su, sv];
}

function samplerFor(texture: Texture, cache: Map<string, Sampler | null>) {
  const cached = cache.get(texture.uuid);
  if (cached !== undefined) return cached;
  const sampler = makeSampler(texture);
  cache.set(texture.uuid, sampler);
  return sampler;
}

function makeSampler(texture: Texture): Sampler | null {
  if (typeof document === "undefined") return null;
  const image = texture.image as (CanvasImageSource & { width?: number; height?: number }) | undefined;
  const width = image?.width ?? 0;
  const height = image?.height ?? 0;
  if (!image || width < 2 || height < 2) return null;
  const limit = 1024;
  const scale = Math.min(1, limit / Math.max(width, height));
  const dw = Math.max(1, Math.round(width * scale));
  const dh = Math.max(1, Math.round(height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = dw;
  canvas.height = dh;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  try {
    ctx.drawImage(image, 0, 0, dw, dh);
  } catch {
    return null;
  }
  let pixels: Uint8ClampedArray;
  try {
    pixels = ctx.getImageData(0, 0, dw, dh).data;
  } catch {
    return null;
  }
  const linear = texture.colorSpace === SRGBColorSpace;
  if (texture.matrixAutoUpdate) texture.updateMatrix();
  const m = texture.matrix.elements;
  const e0 = m[0] ?? 1;
  const e1 = m[1] ?? 0;
  const e3 = m[3] ?? 0;
  const e4 = m[4] ?? 1;
  const e6 = m[6] ?? 0;
  const e7 = m[7] ?? 0;
  const wrapU = texture.wrapS;
  const wrapV = texture.wrapT;
  const flipY = texture.flipY;
  return (u, v) => {
    let su = e0 * u + e3 * v + e6;
    let sv = e1 * u + e4 * v + e7;
    su = wrap(su, wrapU);
    sv = wrap(sv, wrapV);
    if (flipY) sv = 1 - sv;
    return bilinear(pixels, dw, dh, su, sv, linear);
  };
}

function bilinear(
  pixels: Uint8ClampedArray,
  dw: number,
  dh: number,
  su: number,
  sv: number,
  linear: boolean,
): [number, number, number] {
  const x = su * dw - 0.5;
  const y = sv * dh - 0.5;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const tx = x - x0;
  const ty = y - y0;
  const c00 = texel(pixels, dw, dh, x0, y0);
  const c10 = texel(pixels, dw, dh, x0 + 1, y0);
  const c01 = texel(pixels, dw, dh, x0, y0 + 1);
  const c11 = texel(pixels, dw, dh, x0 + 1, y0 + 1);
  const r = c00[0] * (1 - tx) * (1 - ty) + c10[0] * tx * (1 - ty) + c01[0] * (1 - tx) * ty + c11[0] * tx * ty;
  const g = c00[1] * (1 - tx) * (1 - ty) + c10[1] * tx * (1 - ty) + c01[1] * (1 - tx) * ty + c11[1] * tx * ty;
  const b = c00[2] * (1 - tx) * (1 - ty) + c10[2] * tx * (1 - ty) + c01[2] * (1 - tx) * ty + c11[2] * tx * ty;
  return [linear ? srgbToLinear(r) : r / 255, linear ? srgbToLinear(g) : g / 255, linear ? srgbToLinear(b) : b / 255];
}

function texel(pixels: Uint8ClampedArray, dw: number, dh: number, x: number, y: number): [number, number, number] {
  const sx = Math.min(dw - 1, Math.max(0, x));
  const sy = Math.min(dh - 1, Math.max(0, y));
  const index = (sy * dw + sx) * 4;
  return [pixels[index] ?? 255, pixels[index + 1] ?? 255, pixels[index + 2] ?? 255];
}

function wrap(value: number, mode: number) {
  if (!Number.isFinite(value)) return 0;
  if (mode === RepeatWrapping) return value - Math.floor(value);
  if (mode === MirroredRepeatWrapping) {
    const whole = Math.floor(value);
    const frac = value - whole;
    return Math.abs(whole) % 2 === 0 ? frac : 1 - frac;
  }
  if (mode === ClampToEdgeWrapping) return Math.min(1, Math.max(0, value));
  return Math.min(1, Math.max(0, value));
}

function srgbToLinear(byte: number) {
  const s = byte / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}
