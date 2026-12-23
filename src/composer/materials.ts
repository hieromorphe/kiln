import {
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  DoubleSide,
  FrontSide,
  MeshStandardMaterial,
  Points,
  PointsMaterial,
  RepeatWrapping,
  SRGBColorSpace,
  Vector3,
  type Material,
  type Mesh,
  type Object3D,
  type Texture,
} from "three";

const MAP_KEYS = [
  "map",
  "normalMap",
  "roughnessMap",
  "metalnessMap",
  "aoMap",
  "emissiveMap",
  "bumpMap",
  "alphaMap",
  "lightMap",
  "specularMap",
  "displacementMap",
] as const;

const sharedTextures = new WeakSet<Texture>();
const textureNames = new WeakMap<Texture, string>();

export function rememberTextureFile(texture: Texture | null | undefined, fileName: string) {
  if (texture && fileName) textureNames.set(texture, fileName);
}

export function textureFileName(texture: Texture | null | undefined) {
  return texture ? (textureNames.get(texture) ?? "") : "";
}

export function isMesh(obj: Object3D): obj is Mesh {
  return (obj as Mesh).isMesh === true;
}

export function isPoints(obj: Object3D): obj is Points {
  return (obj as Points).isPoints === true;
}

function isDrawn(obj: Object3D): obj is Mesh | Points {
  return isMesh(obj) || isPoints(obj);
}

export function materialsOf(obj: Mesh | Points): Material[] {
  return Array.isArray(obj.material) ? obj.material : [obj.material];
}

export function texturesOf(material: Material): Texture[] {
  const record = material as unknown as Record<string, Texture | null | undefined>;
  const found: Texture[] = [];
  for (const key of MAP_KEYS) {
    const texture = record[key];
    if (texture && texture.isTexture) found.push(texture);
  }
  return found;
}

function checkerTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    for (let y = 0; y < 8; y += 1) {
      for (let x = 0; x < 8; x += 1) {
        ctx.fillStyle = (x + y) % 2 === 0 ? "#cfc6ba" : "#8e877c";
        ctx.fillRect(x * 8, y * 8, 8, 8);
      }
    }
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.repeat.set(6, 6);
  texture.name = "checker";
  sharedTextures.add(texture);
  return texture;
}

let sharedChecker: CanvasTexture | null = null;

export function getChecker(): CanvasTexture {
  if (!sharedChecker) sharedChecker = checkerTexture();
  return sharedChecker;
}

function textureBroken(texture: Texture | null | undefined): boolean {
  if (!texture || sharedTextures.has(texture)) return false;
  const image = texture.image as HTMLImageElement | HTMLCanvasElement | ImageBitmap | undefined;
  if (!image) return true;
  if (image instanceof HTMLImageElement) {
    if (!image.complete) return false;
    return image.naturalWidth === 0;
  }
  const width = "width" in image ? Number(image.width) : 0;
  return !(width > 0);
}

export function diffuseMapUsable(texture: Texture | null | undefined): boolean {
  if (!texture || sharedTextures.has(texture)) return false;
  const image = texture.image as HTMLImageElement | HTMLCanvasElement | ImageBitmap | undefined;
  if (!image) return false;
  if (image instanceof HTMLImageElement) return image.complete && image.naturalWidth > 0;
  const width = "width" in image ? image.width : 0;
  return width > 0;
}

function freeTexture(texture: Texture) {
  const image = texture.image as { close?: () => void } | undefined;
  texture.dispose();
  try {
    image?.close?.();
  } catch {
    // The bitmap was already closed.
  }
  texture.image = null as unknown as Texture["image"];
}

function stripMap(material: MeshStandardMaterial, key: (typeof MAP_KEYS)[number]) {
  const texture = material[key as "map"];
  if (texture && !sharedTextures.has(texture)) freeTexture(texture);
  (material as unknown as Record<string, unknown>)[key] = null;
}

export function toStandard(
  material: Material,
  geometry: BufferGeometry,
  doubleSide: boolean,
  warnings: string[],
): MeshStandardMaterial {
  const side = doubleSide ? DoubleSide : material.side || FrontSide;
  const hasColor = geometry.getAttribute("color") !== undefined;
  if ((material as MeshStandardMaterial).isMeshStandardMaterial) {
    const standard = material as MeshStandardMaterial;
    standard.side = side;
    if (hasColor) standard.vertexColors = true;
    if (standard.map) {
      standard.color.set(0xffffff);
      standard.metalness = 0;
      standard.roughness = 1;
      standard.envMapIntensity = 0;
    }
    repairMaps(standard, warnings);
    rescueVisibility(standard, geometry, warnings);
    return standard;
  }

  const source = material as MeshStandardMaterial & {
    shininess?: number;
    specularMap?: Texture | null;
  };
  const standard = new MeshStandardMaterial({
    name: source.name || "kiln-default",
    color: source.color ? source.color.clone() : 0xc8c1b6,
    map: source.map ?? null,
    normalMap: source.normalMap ?? null,
    bumpMap: source.bumpMap ?? null,
    aoMap: source.aoMap ?? null,
    emissive: source.emissive ? source.emissive.clone() : 0x000000,
    emissiveMap: source.emissiveMap ?? null,
    alphaMap: source.alphaMap ?? null,
    transparent: source.transparent || (source.opacity ?? 1) < 1,
    opacity: source.opacity ?? 1,
    side,
    roughness: 1,
    metalness: 0,
    vertexColors: hasColor || Boolean(source.vertexColors),
    envMapIntensity: 0,
  });
  if (standard.map) standard.color.set(0xffffff);
  repairMaps(standard, warnings);
  rescueVisibility(standard, geometry, warnings);
  source.dispose();
  return standard;
}

function repairMaps(material: MeshStandardMaterial, warnings: string[]) {
  if (material.map && material.color.r < 0.02 && material.color.g < 0.02 && material.color.b < 0.02) {
    material.color.set(0xffffff);
    warnings.push(
      `${material.name || "A material"} had a black diffuse color on top of a texture. Kiln set it to white so the photo stays visible.`,
    );
  }
  for (const key of MAP_KEYS) {
    const texture = (material as unknown as Record<string, Texture | null | undefined>)[key];
    if (!texture || !textureBroken(texture)) continue;
    const name = textureFileName(texture) || texture.name || "texture";
    if (key === "map") {
      warnings.push(`Missing texture ${name}. Using a checker stand-in.`);
      stripMap(material, key);
      material.map = getChecker();
      material.color.set(0xffffff);
    } else {
      warnings.push(`Missing ${key} texture ${name}. That channel was skipped.`);
      stripMap(material, key);
    }
  }
  material.needsUpdate = true;
}

function rescueVisibility(material: MeshStandardMaterial, geometry: BufferGeometry, warnings: string[]) {
  const color = geometry.getAttribute("color");
  if (color) {
    const values = color.array;
    let peak = 0;
    const itemSize = Math.max(1, color.itemSize);
    const step = Math.max(itemSize, Math.floor(values.length / 240 / itemSize) * itemSize);
    for (let index = 0; index < values.length; index += step) {
      for (let channel = 0; channel < itemSize && index + channel < values.length; channel += 1) {
        peak = Math.max(peak, Math.abs(values[index + channel] ?? 0));
      }
    }
    if (peak <= 0.02) {
      geometry.deleteAttribute("color");
      material.vertexColors = false;
      warnings.push(`${material.name || "A material"} had black vertex colors. Kiln ignored them so the scan stays visible.`);
    }
  }
  if (material.opacity <= 0.02 && !material.alphaMap) {
    material.opacity = 1;
    material.transparent = false;
    material.depthWrite = true;
    warnings.push(
      `${material.name || "A material"} was fully transparent with no alpha map. Kiln made it opaque so the scan shows.`,
    );
  }
  material.needsUpdate = true;
}

export function dropResolvedTextureWarnings(root: Object3D, warnings: string[]): string[] {
  if (stillMissingDiffuse(root)) return warnings;
  return warnings.filter((warning) => !warning.includes("Using a checker stand-in") && !warning.startsWith("Missing texture "));
}

function stillMissingDiffuse(root: Object3D): boolean {
  let missing = false;
  root.traverse((obj) => {
    if (!isMesh(obj) || missing) return;
    const geometry = obj.geometry;
    const count = geometry?.index ? geometry.index.count : (geometry?.getAttribute("position")?.count ?? 0);
    if (!count) return;
    for (const material of materialsOf(obj)) {
      const standard = material as MeshStandardMaterial;
      if (!standard.isMeshStandardMaterial || !standard.map) continue;
      if (!diffuseMapUsable(standard.map)) missing = true;
    }
  });
  return missing;
}

export function convertMaterials(root: Object3D, doubleSide: boolean, warnings: string[]) {
  root.traverse((obj) => {
    if (!isMesh(obj)) return;
    const next = materialsOf(obj).map((material) => toStandard(material, obj.geometry, doubleSide, warnings));
    const first = next[0];
    obj.material = next.length === 1 && first ? first : next;
  });
}

export function setDoubleSide(root: Object3D, enabled: boolean) {
  const side = enabled ? DoubleSide : FrontSide;
  root.traverse((obj) => {
    if (!isMesh(obj)) return;
    for (const material of materialsOf(obj)) material.side = side;
  });
}

export async function waitForTextures(root: Object3D, maxMs = 20000) {
  const images: HTMLImageElement[] = [];
  root.traverse((obj) => {
    if (!isMesh(obj)) return;
    for (const material of materialsOf(obj)) {
      for (const texture of texturesOf(material)) {
        const image = texture.image as HTMLImageElement | undefined;
        if (image instanceof HTMLImageElement && !image.complete) images.push(image);
      }
    }
  });
  if (images.length === 0) return;
  await Promise.race([
    Promise.all(images.map((image) => image.decode().catch(() => undefined))),
    new Promise((resolve) => setTimeout(resolve, maxMs)),
  ]);
}

export async function downscaleTextures(root: Object3D, maxSize: number) {
  const seen = new Set<string>();
  const jobs: Promise<void>[] = [];
  root.traverse((obj) => {
    if (!isMesh(obj)) return;
    for (const material of materialsOf(obj)) {
      for (const texture of texturesOf(material)) {
        if (seen.has(texture.uuid) || sharedTextures.has(texture)) continue;
        seen.add(texture.uuid);
        jobs.push(downscaleTexture(texture, maxSize));
      }
    }
  });
  await Promise.all(jobs);
}

async function downscaleTexture(texture: Texture, maxSize: number) {
  const image = texture.image as (CanvasImageSource & { width?: number; height?: number }) | undefined;
  if (!image?.width || !image.height) return;
  if (image.width <= maxSize && image.height <= maxSize) return;
  const scale = maxSize / Math.max(image.width, image.height);
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d")?.drawImage(image, 0, 0, width, height);
  texture.image = canvas;
  texture.needsUpdate = true;
  if (image instanceof ImageBitmap) image.close();
}

export function tagTextures(root: Object3D, blobToName: Map<string, string>) {
  root.traverse((obj) => {
    if (!isMesh(obj)) return;
    for (const material of materialsOf(obj)) {
      for (const texture of texturesOf(material)) {
        const image = texture.image as HTMLImageElement | undefined;
        const src = image instanceof HTMLImageElement ? image.src : "";
        const fileName = src ? blobToName.get(src) : undefined;
        if (fileName) rememberTextureFile(texture, fileName);
      }
    }
  });
}

export function countPoints(root: Object3D): number {
  let count = 0;
  root.traverse((obj) => {
    if (!isPoints(obj) || !obj.geometry) return;
    count += obj.geometry.getAttribute("position")?.count ?? 0;
  });
  return count;
}

type PointShader = {
  uniforms: { uMinPoint?: { value: number } };
  vertexShader: string;
};

let pointPixelFloor = 1;

function keepPointCoverage(material: PointsMaterial) {
  const data = material.userData as { pointMin?: boolean; pointShader?: PointShader };
  if (data.pointMin) return;
  data.pointMin = true;
  material.customProgramCacheKey = () => "kiln-point-min";
  material.onBeforeCompile = (shader) => {
    const program = shader as unknown as PointShader;
    program.uniforms.uMinPoint = { value: pointPixelFloor };
    if (!program.vertexShader.includes("uniform float uMinPoint")) {
      program.vertexShader = `uniform float uMinPoint;\n${program.vertexShader}`;
    }
    program.vertexShader = program.vertexShader.replace(
      "#include <logdepthbuf_vertex>",
      "gl_PointSize = max(gl_PointSize, uMinPoint);\n\t#include <logdepthbuf_vertex>",
    );
    data.pointShader = program;
  };
}

/** One CSS pixel, in the renderer's device pixels. Stops the cloud dimming when the still view raises the pixel ratio. */
export function syncPointPixels(root: Object3D, pixelRatio: number) {
  pointPixelFloor = Math.max(1, pixelRatio);
  root.traverse((obj) => {
    if (!isPoints(obj)) return;
    const list = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const entry of list) {
      if (!(entry instanceof PointsMaterial)) continue;
      const data = entry.userData as { pointMin?: boolean; pointShader?: PointShader };
      if (!data.pointMin) {
        keepPointCoverage(entry);
        entry.needsUpdate = true;
      }
      if (data.pointShader?.uniforms.uMinPoint) data.pointShader.uniforms.uMinPoint.value = pointPixelFloor;
    }
  });
}
export function fitPointSize(root: Object3D) {
  const size = new Vector3();
  root.traverse((obj) => {
    if (!isPoints(obj) || !obj.geometry) return;
    const material = obj.material as PointsMaterial;
    if (!material?.isPointsMaterial) return;
    if (!obj.geometry.boundingBox) obj.geometry.computeBoundingBox();
    const bounds = obj.geometry.boundingBox;
    if (!bounds || bounds.isEmpty()) return;
    bounds.getSize(size);
    const diag = Math.hypot(size.x, size.y, size.z) || 1;
    const count = Math.max(1, obj.geometry.getAttribute("position")?.count ?? 1);
    material.size = Math.max((diag / Math.sqrt(count)) * 0.85, diag * 0.0004);
    material.sizeAttenuation = true;
    if (obj.geometry.getAttribute("color") && !material.map) material.vertexColors = true;
    keepPointCoverage(material);
    material.needsUpdate = true;
  });
}

function thinPointGeometry(geometry: BufferGeometry, budget: number) {
  const position = geometry.getAttribute("position");
  if (!position || position.count <= budget) return geometry;
  const step = Math.ceil(position.count / budget);
  const count = Math.ceil(position.count / step);
  const nextPos = new Float32Array(count * 3);
  const color = geometry.getAttribute("color");
  const uv = geometry.getAttribute("uv");
  const nextCol = color ? new Float32Array(count * color.itemSize) : null;
  const nextUv = uv ? new Float32Array(count * uv.itemSize) : null;
  let written = 0;
  for (let i = 0; i < position.count && written < count; i += step) {
    nextPos[written * 3] = position.getX(i);
    nextPos[written * 3 + 1] = position.getY(i);
    nextPos[written * 3 + 2] = position.getZ(i);
    if (nextCol && color) {
      for (let channel = 0; channel < color.itemSize; channel += 1) nextCol[written * color.itemSize + channel] = color.getComponent(i, channel);
    }
    if (nextUv && uv) {
      for (let channel = 0; channel < uv.itemSize; channel += 1) nextUv[written * uv.itemSize + channel] = uv.getComponent(i, channel);
    }
    written += 1;
  }
  const next = new BufferGeometry();
  next.setAttribute("position", new BufferAttribute(nextPos.subarray(0, written * 3), 3));
  if (nextCol && color) next.setAttribute("color", new BufferAttribute(nextCol.subarray(0, written * color.itemSize), color.itemSize));
  if (nextUv && uv) next.setAttribute("uv", new BufferAttribute(nextUv.subarray(0, written * uv.itemSize), uv.itemSize));
  geometry.dispose();
  return next;
}

export function thinPoints(root: Object3D, budget: number) {
  const clouds: Points[] = [];
  let before = 0;
  root.traverse((obj) => {
    if (!isPoints(obj) || !obj.geometry) return;
    const count = obj.geometry.getAttribute("position")?.count ?? 0;
    if (count <= 0) return;
    clouds.push(obj);
    before += count;
  });
  if (before <= budget || budget <= 0) return { before, after: before };
  let after = 0;
  for (const cloud of clouds) {
    const count = cloud.geometry.getAttribute("position")?.count ?? 0;
    const share = Math.max(1, Math.round((count / before) * budget));
    cloud.geometry = thinPointGeometry(cloud.geometry, share);
    after += cloud.geometry.getAttribute("position")?.count ?? 0;
  }
  return { before, after };
}

export function swatchOf(root: Object3D): string {
  let hex = "#9a9186";
  root.traverse((obj) => {
    if (!isMesh(obj)) return;
    const material = materialsOf(obj)[0] as MeshStandardMaterial | undefined;
    if (material?.color) hex = `#${material.color.getHexString()}`;
  });
  return hex;
}

export function countTriangles(root: Object3D): number {
  let count = 0;
  root.traverse((obj) => {
    if (!isMesh(obj) || !obj.geometry) return;
    const geometry = obj.geometry;
    if (geometry.index) count += geometry.index.count / 3;
    else if (geometry.attributes.position) count += geometry.attributes.position.count / 3;
  });
  return Math.round(count);
}

export function estimateBytes(root: Object3D): number {
  let bytes = 0;
  const geometries = new Set<string>();
  const textures = new Set<string>();
  root.traverse((obj) => {
    if (!isDrawn(obj) || !obj.geometry) return;
    if (!geometries.has(obj.geometry.uuid)) {
      geometries.add(obj.geometry.uuid);
      const geometry = obj.geometry;
      for (const attribute of Object.values(geometry.attributes)) {
        if (attribute && "array" in attribute) bytes += attribute.array.byteLength;
      }
      if (geometry.index) bytes += geometry.index.array.byteLength;
    }
    for (const material of materialsOf(obj)) {
      for (const texture of texturesOf(material)) {
        if (textures.has(texture.uuid)) continue;
        textures.add(texture.uuid);
        const image = texture.image as { width?: number; height?: number } | undefined;
        if (image?.width && image?.height) bytes += image.width * image.height * 4;
      }
    }
  });
  return bytes;
}

export function prepareGeometry(root: Object3D) {
  root.traverse((obj) => {
    if (!isDrawn(obj) || !obj.geometry) return;
    const geometry = obj.geometry;
    if (isMesh(obj) && !geometry.getAttribute("normal")) geometry.computeVertexNormals();
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    if (!geometry.boundingSphere) geometry.computeBoundingSphere();
  });
}

export function recomputeNormals(root: Object3D) {
  root.traverse((obj) => {
    if (!isMesh(obj) || !obj.geometry) return;
    obj.geometry.computeVertexNormals();
    const normal = obj.geometry.getAttribute("normal");
    if (normal) normal.needsUpdate = true;
  });
}

type RefMap = Map<string, number>;

export function createRefCounts() {
  return {
    geometry: new Map<string, number>(),
    material: new Map<string, number>(),
    texture: new Map<string, number>(),
  };
}

function bump(map: RefMap, id: string, delta: number) {
  map.set(id, (map.get(id) ?? 0) + delta);
}

export function retainObject(root: Object3D, counts: ReturnType<typeof createRefCounts>) {
  root.traverse((obj) => {
    if (!isDrawn(obj) || !obj.geometry) return;
    bump(counts.geometry, obj.geometry.uuid, 1);
    for (const material of materialsOf(obj)) {
      bump(counts.material, material.uuid, 1);
      for (const texture of texturesOf(material)) bump(counts.texture, texture.uuid, 1);
    }
  });
}

export function releaseObject(root: Object3D, counts: ReturnType<typeof createRefCounts>) {
  root.traverse((obj) => {
    if (!isDrawn(obj) || !obj.geometry) return;
    const geometryCount = (counts.geometry.get(obj.geometry.uuid) ?? 1) - 1;
    if (geometryCount <= 0) {
      counts.geometry.delete(obj.geometry.uuid);
      obj.geometry.dispose();
    } else {
      counts.geometry.set(obj.geometry.uuid, geometryCount);
    }
    for (const material of materialsOf(obj)) {
      const materialCount = (counts.material.get(material.uuid) ?? 1) - 1;
      if (materialCount <= 0) {
        counts.material.delete(material.uuid);
        for (const texture of texturesOf(material)) {
          const textureCount = (counts.texture.get(texture.uuid) ?? 1) - 1;
          if (textureCount <= 0) {
            counts.texture.delete(texture.uuid);
            if (!sharedTextures.has(texture)) freeTexture(texture);
          } else {
            counts.texture.set(texture.uuid, textureCount);
          }
        }
        material.dispose();
      } else {
        counts.material.set(material.uuid, materialCount);
      }
    }
  });
}

export async function detachBlobImages(root: Object3D): Promise<Set<string>> {
  const released = new Set<string>();
  root.traverse((obj) => {
    if (!isMesh(obj)) return;
    for (const material of materialsOf(obj)) {
      for (const texture of texturesOf(material)) {
        const image = texture.image as HTMLImageElement | undefined;
        if (!(image instanceof HTMLImageElement) || !image.complete || image.naturalWidth <= 0) continue;
        const src = image.src;
        if (!src.startsWith("blob:")) continue;
        const canvas = document.createElement("canvas");
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const ctx = canvas.getContext("2d");
        if (!ctx) continue;
        ctx.drawImage(image, 0, 0);
        texture.image = canvas;
        texture.needsUpdate = true;
        released.add(src);
      }
    }
  });
  return released;
}

export function disposeUntracked(root: Object3D) {
  root.traverse((obj) => {
    if (!isDrawn(obj) || !obj.geometry) return;
    obj.geometry.dispose();
    for (const material of materialsOf(obj)) {
      for (const texture of texturesOf(material)) {
        if (!sharedTextures.has(texture)) freeTexture(texture);
      }
      material.dispose();
    }
  });
}

export function isSharedTexture(texture: Texture) {
  return sharedTextures.has(texture);
}
