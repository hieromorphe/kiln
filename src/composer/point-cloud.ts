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

export const CLOUD_CAP = 4_000_000;

type Paint = Material & {
  color?: Color;
  map?: Texture | null;
  vertexColors?: boolean;
};

export type CloudSwap = {
  triangles: number;
  points: number;
  source: number;
  textured: boolean;
  detached: Mesh[];
  created: Points[];
};

export function replaceMeshesWithPoints(root: Object3D, budget = CLOUD_CAP): CloudSwap {
  const meshes: Mesh[] = [];
  root.traverse((obj) => {
    if (isMesh(obj) && obj.geometry?.getAttribute("position") && obj.parent) meshes.push(obj);
  });
  const samplers = new Map<string, Sampler | null>();
  const detached: Mesh[] = [];
  const created: Points[] = [];
  let triangles = 0;
  let available = 0;
  let textured = false;
  for (const mesh of meshes) {
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const built = materials.length > 1 ? cloudFromSurface(mesh, samplers, budget) : cloudFromVertices(mesh, samplers, budget);
    const count = built.geometry.getAttribute("position")?.count ?? 0;
    if (count <= 0) {
      built.geometry.dispose();
      continue;
    }
    triangles += meshTriangles(mesh);
    available += built.available;
    if (built.geometry.userData.textured === true) textured = true;
    const cloud = new Points(
      built.geometry,
      new PointsMaterial({
        color: 0xffffff,
        size: 0.01,
        sizeAttenuation: true,
        vertexColors: true,
      }),
    );
    cloud.name = mesh.name;
    cloud.visible = mesh.visible;
    cloud.position.copy(mesh.position);
    cloud.quaternion.copy(mesh.quaternion);
    cloud.scale.copy(mesh.scale);
    mesh.parent?.add(cloud);
    created.push(cloud);
    detached.push(mesh);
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
}

function meshTriangles(mesh: Mesh) {
  const geometry = mesh.geometry;
  const position = geometry.getAttribute("position");
  if (!position) return 0;
  if (geometry.index) return Math.floor(geometry.index.count / 3);
  return Math.floor(position.count / 3);
}

function cloudFromVertices(mesh: Mesh, samplers: Map<string, Sampler | null>, budget: number) {
  const geometry = mesh.geometry;
  const position = geometry.getAttribute("position");
  const uv = texcoord(geometry, material.map ?? null);
  const color = geometry.getAttribute("color");
  const material = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as Paint;
  const tint = material.color ?? new Color(1, 1, 1);
  const sampler = material.map && uv ? samplerFor(material.map, samplers) : null;
  const useVertex = Boolean(color) && material.vertexColors !== false;
  const step = position.count > budget ? Math.ceil(position.count / budget) : 1;
  const kept = Math.ceil(position.count / step);
  const nextPos = new Float32Array(kept * 3);
  const nextCol = new Float32Array(kept * 3);
  let written = 0;
  for (let i = 0; i < position.count && written < kept; i += step) {
    const x = position.getX(i);
    const y = position.getY(i);
    const z = position.getZ(i);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    let r = tint.r;
    let g = tint.g;
    let b = tint.b;
    if (sampler && uv) {
      const sample = sampler(uv.getX(i), uv.getY(i));
      r *= sample[0];
      g *= sample[1];
      b *= sample[2];
    }
    if (useVertex && color && !(sampler && uv)) {
      const cr = color.getX(i);
      const cg = color.itemSize > 1 ? color.getY(i) : cr;
      const cb = color.itemSize > 2 ? color.getZ(i) : cr;
      r *= Number.isFinite(cr) ? cr : 1;
      g *= Number.isFinite(cg) ? cg : 1;
      b *= Number.isFinite(cb) ? cb : 1;
    }
    nextPos[written * 3] = x;
    nextPos[written * 3 + 1] = y;
    nextPos[written * 3 + 2] = z;
    nextCol[written * 3] = r;
    nextCol[written * 3 + 1] = g;
    nextCol[written * 3 + 2] = b;
    written += 1;
  }
  return { geometry: finishCloud(nextPos, nextCol, written, Boolean(sampler)), available: position.count };
}

function cloudFromSurface(mesh: Mesh, samplers: Map<string, Sampler | null>, budget: number) {
  const geometry = mesh.geometry;
  const position = geometry.getAttribute("position");
  const index = geometry.getIndex();
  const uv = texcoord(geometry, material.map ?? null);
  const color = geometry.getAttribute("color");
  const triCount = index ? Math.floor(index.count / 3) : Math.floor(position.count / 3);
  const step = triCount > budget ? Math.ceil(triCount / budget) : 1;
  const kept = Math.ceil(triCount / step);
  const nextPos = new Float32Array(kept * 3);
  const nextCol = new Float32Array(kept * 3);
  let written = 0;
  let textured = false;
  for (let tri = 0; tri < triCount && written < kept; tri += step) {
    const ia = index ? index.getX(tri * 3) : tri * 3;
    const ib = index ? index.getX(tri * 3 + 1) : tri * 3 + 1;
    const ic = index ? index.getX(tri * 3 + 2) : tri * 3 + 2;
    const ax = position.getX(ia);
    const ay = position.getY(ia);
    const az = position.getZ(ia);
    const bx = position.getX(ib);
    const by = position.getY(ib);
    const bz = position.getZ(ib);
    const cx = position.getX(ic);
    const cy = position.getY(ic);
    const cz = position.getZ(ic);
    if (![ax, ay, az, bx, by, bz, cx, cy, cz].every(Number.isFinite)) continue;
    const material = materialAt(mesh, tri) as Paint;
    const tint = material.color ?? new Color(1, 1, 1);
    const sampler = material.map && uv ? samplerFor(material.map, samplers) : null;
    if (sampler) textured = true;
    const useVertex = Boolean(color) && Boolean(material.vertexColors);
    let r = tint.r;
    let g = tint.g;
    let b = tint.b;
    if (sampler && uv) {
      const sample = sampler((uv.getX(ia) + uv.getX(ib) + uv.getX(ic)) / 3, (uv.getY(ia) + uv.getY(ib) + uv.getY(ic)) / 3);
      r *= sample[0];
      g *= sample[1];
      b *= sample[2];
    } else if (useVertex && color) {
      const cr = (color.getX(ia) + color.getX(ib) + color.getX(ic)) / 3;
      const cg = color.itemSize > 1 ? (color.getY(ia) + color.getY(ib) + color.getY(ic)) / 3 : cr;
      const cb = color.itemSize > 2 ? (color.getZ(ia) + color.getZ(ib) + color.getZ(ic)) / 3 : cr;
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
  }
  return { geometry: finishCloud(nextPos, nextCol, written, textured), available: triCount };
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

function finishCloud(position: Float32Array, color: Float32Array, written: number, textured: boolean) {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(written === position.length / 3 ? position : position.slice(0, written * 3), 3));
  geometry.setAttribute("color", new BufferAttribute(written === color.length / 3 ? color : color.slice(0, written * 3), 3));
  geometry.userData.textured = textured;
  return geometry;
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
  return (u, v) => {
    const [su, sv] = mapUv(u, v, texture);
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
