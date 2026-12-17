import {
  BufferAttribute,
  BufferGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  Points,
  Vector3,
  type Material,
  type Object3D,
  type Texture,
} from "three";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { OBJExporter } from "three/addons/exporters/OBJExporter.js";
import { UserError, errorText, isHeavyError, safeName } from "@/composer/format";
import { sealGlbImages } from "@/composer/glb-seal";
import { countPoints, countTriangles, isMesh, isPoints, isSharedTexture, materialsOf, textureFileName, texturesOf } from "@/composer/materials";
import type { ProgressUpdate, TextureChoice } from "@/composer/types";

export type ExportRequest = {
  roots: Object3D[];
  filename: string;
  format: "glb" | "gltf";
  maxTexture: TextureChoice;
  optimize: boolean;
  bake: boolean;
};

type Backup = { texture: Texture; image: unknown };

function nextFrame() {
  return new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
}

function sizeLadder(maxTexture: TextureChoice, optimize: boolean): number[] {
  const steps = [8192, 4096, 2048, 1024, 512];
  if (maxTexture == null) return optimize ? steps : [Number.POSITIVE_INFINITY, ...steps];
  let start: number = maxTexture;
  if (optimize) {
    const index = steps.indexOf(maxTexture);
    start = index >= 0 && index < steps.length - 1 ? steps[index + 1]! : Math.max(512, Math.floor(maxTexture / 2));
  }
  const ladder = steps.filter((size) => size <= start);
  if (ladder[0] !== start) ladder.unshift(start);
  return ladder.length > 0 ? ladder : [512];
}

function exportableImage(image: unknown): boolean {
  return (
    image instanceof HTMLImageElement ||
    image instanceof HTMLCanvasElement ||
    (typeof ImageBitmap !== "undefined" && image instanceof ImageBitmap) ||
    (typeof OffscreenCanvas !== "undefined" && image instanceof OffscreenCanvas)
  );
}

function fitTextures(root: Object3D, maxSize: number): Backup[] {
  const backups: Backup[] = [];
  const seen = new Set<string>();
  const limit = Number.isFinite(maxSize) ? maxSize : Number.POSITIVE_INFINITY;
  root.traverse((obj) => {
    if (!isMesh(obj)) return;
    for (const material of materialsOf(obj)) {
      for (const texture of texturesOf(material)) {
        if (seen.has(texture.uuid)) continue;
        seen.add(texture.uuid);
        texture.userData.mimeType = "image/png";
        if (typeof texture.name === "string" && /\.(png|jpe?g|webp)$/i.test(texture.name)) {
          texture.name = texture.name.replace(/\.(png|jpe?g|webp)$/i, "");
        }
        if (typeof texture.channel !== "number") texture.channel = 0;
        const image = texture.image as { width?: number; height?: number } | undefined;
        if (!image?.width || !image.height) continue;
        if (!exportableImage(texture.image)) continue;
        const enhanced = texture.userData.kilnEnhanced === true;
        const tooBig = !enhanced && (image.width > limit || image.height > limit);
        const alreadyCanvas = texture.image instanceof HTMLCanvasElement;
        if (!tooBig && alreadyCanvas) continue;
        const scale = tooBig ? limit / Math.max(image.width, image.height) : 1;
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(image.width * scale));
        canvas.height = Math.max(1, Math.round(image.height * scale));
        const ctx = canvas.getContext("2d");
        if (!ctx) continue;
        ctx.drawImage(texture.image as CanvasImageSource, 0, 0, canvas.width, canvas.height);
        backups.push({ texture, image: texture.image });
        texture.image = canvas;
        texture.needsUpdate = true;
      }
    }
  });
  return backups;
}

function enhancedEdge(root: Object3D): number {
  let edge = 0;
  root.traverse((obj) => {
    if (!isMesh(obj)) return;
    for (const material of materialsOf(obj)) {
      const map = (material as MeshStandardMaterial).map;
      if (!map || map.userData.kilnEnhanced !== true) continue;
      const image = map.image as { width?: number; height?: number } | undefined;
      edge = Math.max(edge, image?.width ?? 0, image?.height ?? 0);
    }
  });
  return edge;
}

function countPhotoMaps(root: Object3D): number {
  const seen = new Set<string>();
  root.traverse((obj) => {
    if (!isMesh(obj)) return;
    for (const material of materialsOf(obj)) {
      const map = (material as MeshStandardMaterial).map;
      if (!map) continue;
      const image = map.image as { width?: number } | undefined;
      if (image?.width) seen.add(map.uuid);
    }
  });
  return seen.size;
}

function restoreTextures(backups: Backup[]) {
  for (const backup of backups) {
    backup.texture.image = backup.image;
    backup.texture.needsUpdate = true;
  }
}

function bakeRoots(roots: Object3D[]) {
  const root = new Group();
  root.name = "KilnExport";
  const geometries: BufferGeometry[] = [];
  for (const source of roots) {
    source.updateWorldMatrix(true, true);
    const group = new Group();
    group.name = source.name || "model";
    source.traverse((child) => {
      if (isPoints(child) && child.geometry?.getAttribute("position")) {
        const geometry = child.geometry.clone();
        geometry.applyMatrix4(child.matrixWorld);
        geometries.push(geometry);
        const cloud = new Points(geometry, child.material);
        cloud.name = child.name || group.name;
        group.add(cloud);
        return;
      }
      if (!isMesh(child) || !child.geometry?.getAttribute("position")) return;
      const geometry = child.geometry.clone();
      geometry.applyMatrix4(child.matrixWorld);
      geometries.push(geometry);
      const mesh = new Mesh(geometry, child.material);
      mesh.name = child.name || group.name;
      group.add(mesh);
    });
    if (group.children.length > 0) root.add(group);
  }
  if (root.children.length === 0) throw new UserError("Nothing visible to export.");
  return {
    root,
    cleanup: () => {
      for (const geometry of geometries) geometry.dispose();
    },
  };
}

function cloneRoots(roots: Object3D[]) {
  const root = new Group();
  root.name = "KilnExport";
  for (const source of roots) {
    const clone = source.clone(true);
    clone.visible = true;
    clone.traverse((child) => {
      child.visible = true;
    });
    root.add(clone);
  }
  if (root.children.length === 0) throw new UserError("Nothing visible to export.");
  return { root, cleanup: () => undefined };
}

function friendlyExportError(err: unknown): UserError {
  const text = errorText(err);
  if (/invalid image/i.test(text)) {
    return new UserError(
      "A texture couldn’t be packed. Reload in low-memory mode, or export again at 1024.",
    );
  }
  if (isHeavyError(err)) {
    return new UserError(
      "Export ran out of memory even at the smallest texture size. Hide other models or use a decimated scan.",
    );
  }
  return new UserError(text);
}

export async function exportScene(
  request: ExportRequest,
  onProgress: (progress: ProgressUpdate) => void,
): Promise<{ blob: Blob; filename: string; note?: string }> {
  if (request.roots.length === 0) throw new UserError("Nothing visible to export.");
  let note: string | undefined;
  let built: { root: Group; cleanup: () => void };
  onProgress({
    title: request.bake ? "Baking transforms…" : "Collecting meshes…",
    detail: request.bake ? "Copying geometry so the arrangement is stored in the vertices." : undefined,
    progress: 0.08,
  });
  await nextFrame();
  try {
    built = request.bake ? bakeRoots(request.roots) : cloneRoots(request.roots);
  } catch (err) {
    if (!request.bake || !isHeavyError(err)) throw err instanceof UserError ? err : friendlyExportError(err);
    built = cloneRoots(request.roots);
    note = "Transforms were saved as nodes because baking the geometry ran out of memory. The GLB still opens in the same place.";
  }

  const sizes = sizeLadder(request.maxTexture, request.optimize);
  let lastError: unknown;
  try {
    for (let index = 0; index < sizes.length; index += 1) {
      const size = sizes[index] ?? 512;
      const enhanced = index === 0 ? enhancedEdge(built.root) : 0;
      const cap = Number.isFinite(size) ? size : Number.POSITIVE_INFINITY;
      const limit = Math.max(cap, enhanced);
      const label = Number.isFinite(limit) ? `${limit}px` : "original";
      onProgress({
        title: index === 0 ? "Encoding GLB…" : `Retrying at ${label}…`,
        detail:
          index === 0
            ? "Large textures make this the slow step."
            : "The previous attempt ran out of memory.",
        progress: 0.25 + index * 0.18,
      });
      await nextFrame();
      const backups = fitTextures(built.root, limit);
      try {
        const exporter = new GLTFExporter();
        const binary = request.format === "glb";
        const result = await exporter.parseAsync(built.root, {
          binary,
          onlyVisible: true,
          trs: false,
          maxTextureSize: Number.isFinite(limit) ? limit : Number.POSITIVE_INFINITY,
        });
        restoreTextures(backups);
        const bytes = result instanceof ArrayBuffer ? sealGlbImages(result) : null;
        const blob = bytes
          ? new Blob([bytes], { type: "model/gltf-binary" })
          : new Blob([JSON.stringify(result)], { type: "model/gltf+json" });
        if (index > 0) {
          note = `${note ? `${note} ` : ""}Exported at ${label} instead of the texture size you picked.`;
        }
        if (countPhotoMaps(built.root) === 0) {
          const points = countPoints(built.root);
          const triangles = countTriangles(built.root);
          if (points > 0 && triangles <= 0) {
            note = `${note ? `${note} ` : ""}Point cloud. Colors, when the file has them, are stored on the vertices.`;
          } else {
            note = `${note ? `${note} ` : ""}No photo texture was on this model, so the file is the plain geometry. Open the scan folder so the JPG or PNG is beside the OBJ, GLB, or glTF, then export again.`;
            if (points > 0) note = `${note} The point cloud is in the same file.`;
          }
        } else if (binary && enhanced > 0) {
          note = `${note ? `${note} ` : ""}The enhanced photo is stored inside the GLB, not the original file from the scan folder.`;
        } else if (binary) {
          note = `${note ? `${note} ` : ""}The photo is stored inside the GLB.`;
        }
        const extension = binary ? "glb" : "gltf";
        return { blob, filename: `${safeName(request.filename)}.${extension}`, note };
      } catch (err) {
        restoreTextures(backups);
        lastError = err;
        const canRetry = index < sizes.length - 1 && isHeavyError(err);
        if (!canRetry) break;
      }
    }
  } finally {
    built.cleanup();
  }
  throw friendlyExportError(lastError);
}

function materialName(material: Material, index: number) {
  return material.name || `material_${index}`;
}

export function buildCompanionMtl(roots: Object3D[], textureNames = new Map<string, string>()): string {
  const lines = ["# Kiln companion material.", ""];
  const seen = new Set<string>();
  let index = 0;
  for (const root of roots) {
    root.traverse((obj) => {
      if (!isMesh(obj)) return;
      for (const material of materialsOf(obj)) {
        const name = materialName(material, index);
        index += 1;
        if (seen.has(name)) continue;
        seen.add(name);
        lines.push(`newmtl ${name}`);
        const standard = material as MeshStandardMaterial;
        if (standard.color) {
          lines.push(
            `Kd ${standard.color.r.toFixed(4)} ${standard.color.g.toFixed(4)} ${standard.color.b.toFixed(4)}`,
          );
        }
        const linked = standard.map ? textureNames.get(standard.map.uuid) : "";
        const fileName = linked || textureFileName(standard.map);
        if (fileName) lines.push(`map_Kd ${fileName}`);
        lines.push("");
      }
    });
  }
  if (seen.size === 0) lines.push("newmtl material", "Kd 0.78 0.76 0.72", "");
  return lines.join("\n");
}

function uniqueMaterialNames(roots: Object3D[]) {
  const seen = new Set<Material>();
  const names = new Set<string>();
  for (const root of roots) {
    root.traverse((obj) => {
      if (!isMesh(obj)) return;
      for (const material of materialsOf(obj)) {
        if (seen.has(material)) continue;
        seen.add(material);
        const base = material.name || "material";
        let name = base;
        let copy = 2;
        while (names.has(name)) {
          name = `${base}_${copy}`;
          copy += 1;
        }
        material.name = name;
        names.add(name);
      }
    });
  }
}

function extractGroup(geometry: BufferGeometry, start: number, count: number): BufferGeometry {
  const next = new BufferGeometry();
  const index = geometry.getIndex();
  const position = geometry.getAttribute("position");
  const src: number[] = [];
  if (index) {
    const end = Math.min(index.count, start + count);
    for (let i = start; i < end; i += 1) src.push(index.getX(i));
  } else if (position) {
    const end = Math.min(position.count, start + count);
    for (let i = start; i < end; i += 1) src.push(i);
  }
  const remap = new Map<number, number>();
  const compact: number[] = [];
  for (const vertex of src) {
    let mapped = remap.get(vertex);
    if (mapped == null) {
      mapped = remap.size;
      remap.set(vertex, mapped);
    }
    compact.push(mapped);
  }
  const order = [...remap.keys()];
  for (const name of Object.keys(geometry.attributes)) {
    const attr = geometry.getAttribute(name);
    if (!attr) continue;
    const item = attr.itemSize;
    const array = new Float32Array(order.length * item);
    for (let i = 0; i < order.length; i += 1) {
      const from = order[i] ?? 0;
      for (let channel = 0; channel < item; channel += 1) array[i * item + channel] = attr.getComponent(from, channel);
    }
    next.setAttribute(name, new BufferAttribute(array, item, attr.normalized));
  }
  next.setIndex(compact);
  return next;
}

function placeMesh(mesh: Mesh, geometry: BufferGeometry, material: Material): Mesh {
  const piece = new Mesh(geometry, material);
  piece.name = mesh.name;
  piece.visible = true;
  piece.matrix.copy(mesh.matrixWorld);
  piece.matrix.decompose(piece.position, piece.quaternion, piece.scale);
  return piece;
}

export function splitMesh(mesh: Mesh): Mesh[] {
  const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  if (materials.length <= 1) {
    const material = materials[0];
    if (!material) return [];
    if (!material.name) material.name = mesh.name || "material";
    return [placeMesh(mesh, mesh.geometry, material)];
  }
  const groups = mesh.geometry.groups.length > 0
    ? mesh.geometry.groups
    : [{ start: 0, count: mesh.geometry.getIndex()?.count ?? mesh.geometry.getAttribute("position")?.count ?? 0, materialIndex: 0 }];
  const pieces: Mesh[] = [];
  for (const group of groups) {
    if (group.count <= 0) continue;
    const materialIndex = group.materialIndex ?? 0;
    const material = materials[materialIndex] ?? materials[0];
    if (!material) continue;
    if (!material.name) material.name = `material_${materialIndex + 1}`;
    pieces.push(placeMesh(mesh, extractGroup(mesh.geometry, group.start, group.count), material));
  }
  return pieces;
}

function textureExportName(texture: Texture, index: number, used: Set<string>): string {
  const remembered = textureFileName(texture);
  const raw = (remembered || texture.name || `texture_${index + 1}`).replace(/\s+enhanced$/i, "");
  const stem = raw.replace(/\.(png|jpe?g|webp)$/i, "").replace(/[<>:"|?*\\/\u0000-\u001f]/g, "_").trim() || `texture_${index + 1}`;
  let name = `${stem}.png`;
  let copy = 2;
  while (used.has(name.toLowerCase())) {
    name = `${stem}-${copy}.png`;
    copy += 1;
  }
  used.add(name.toLowerCase());
  return name;
}

async function texturePng(texture: Texture): Promise<Blob | null> {
  const image = texture.image as CanvasImageSource & { width?: number; height?: number };
  const width = image?.width ?? 0;
  const height = image?.height ?? 0;
  if (!image || width < 2 || height < 2) return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(image, 0, 0, width, height);
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), "image/png"));
}

export async function exportObj(
  roots: Object3D[],
  filename: string,
  onProgress: (progress: ProgressUpdate) => void,
): Promise<{ obj: Blob; mtl: Blob; objName: string; mtlName: string; textures: { name: string; blob: Blob }[]; points: number }> {
  if (roots.length === 0) throw new UserError("Nothing visible to export.");
  uniqueMaterialNames(roots);
  onProgress({
    title: "Writing OBJ…",
    detail: "Geometry, materials, and the photos currently on the model.",
    progress: 0.2,
  });
  await nextFrame();
  const group = new Group();
  for (const root of roots) {
    root.updateWorldMatrix(true, true);
    root.traverse((obj) => {
      if (!isMesh(obj)) return;
      for (const piece of splitMesh(obj)) group.add(piece);
    });
  }
  group.updateWorldMatrix(true, true);
  let text = "";
  try {
    text = group.children.length > 0 ? new OBJExporter().parse(group) : "";
  } catch (err) {
    if (isHeavyError(err)) {
      throw new UserError("OBJ export ran out of memory. Export GLB, or use a lighter mesh.");
    }
    throw new UserError(errorText(err));
  }
  text = appendPointRecords(roots, text);
  const points = countPointsFrom(roots);

  const maps: Texture[] = [];
  const seenMaps = new Set<string>();
  for (const root of roots) {
    root.traverse((obj) => {
      if (!isMesh(obj)) return;
      for (const material of materialsOf(obj)) {
        const map = (material as MeshStandardMaterial).map;
        if (!map || isSharedTexture(map) || seenMaps.has(map.uuid)) continue;
        seenMaps.add(map.uuid);
        maps.push(map);
      }
    });
  }
  const usedNames = new Set<string>();
  const textureNames = new Map<string, string>();
  const textures: { name: string; blob: Blob }[] = [];
  for (let index = 0; index < maps.length; index += 1) {
    const map = maps[index];
    if (!map) continue;
    onProgress({
      title: "Writing textures…",
      detail: `${index + 1} of ${maps.length}`,
      progress: 0.45 + (index / Math.max(maps.length, 1)) * 0.4,
    });
    await nextFrame();
    const blob = await texturePng(map);
    if (!blob) continue;
    const name = textureExportName(map, index, usedNames);
    textureNames.set(map.uuid, name);
    textures.push({ name, blob });
  }

  const stem = safeName(filename);
  const objName = `${stem}.obj`;
  const mtlName = `${stem}.mtl`;
  const obj = new Blob([`mtllib ${mtlName}\n${text}`], { type: "text/plain" });
  const mtl = new Blob([buildCompanionMtl(roots, textureNames)], { type: "text/plain" });
  return { obj, mtl, objName, mtlName, textures, points };
}

function countPointsFrom(roots: Object3D[]) {
  let count = 0;
  for (const root of roots) count += countPoints(root);
  return count;
}

function appendPointRecords(roots: Object3D[], text: string) {
  let base = 0;
  for (const line of text.split("\n")) {
    if (line.startsWith("v ")) base += 1;
  }
  const lines: string[] = [];
  const point = new Vector3();
  for (const root of roots) {
    root.updateWorldMatrix(true, true);
    root.traverse((obj) => {
      if (!isPoints(obj) || !obj.geometry) return;
      const position = obj.geometry.getAttribute("position");
      if (!position || position.count === 0) return;
      const color = obj.geometry.getAttribute("color");
      const name = (obj.name || root.name || "cloud").replace(/[\s\r\n]+/g, "_");
      lines.push(`o ${name}`);
      for (let i = 0; i < position.count; i += 1) {
        point.fromBufferAttribute(position, i).applyMatrix4(obj.matrixWorld);
        let row = `v ${point.x} ${point.y} ${point.z}`;
        if (color) {
          const r = color.getX(i);
          const g = color.itemSize > 1 ? color.getY(i) : r;
          const b = color.itemSize > 2 ? color.getZ(i) : r;
          row += ` ${r} ${g} ${b}`;
        }
        lines.push(row);
      }
      for (let i = 0; i < position.count; i += 1) lines.push(`p ${base + i + 1}`);
      base += position.count;
    });
  }
  if (lines.length === 0) return text;
  const body = text.endsWith("\n") || text.length === 0 ? text : `${text}\n`;
  return `${body}${lines.join("\n")}\n`;
}

export async function downloadBlob(blob: Blob, filename: string): Promise<boolean> {
  const saved = await saveBlob(blob, filename);
  return Boolean(saved);
}

/** Saves one file. On the desktop app this is the path the user chose. */
export async function saveBlob(blob: Blob, filename: string): Promise<string | null> {
  const save = typeof window !== "undefined" ? window.kiln?.saveBytes : undefined;
  if (save) {
    const saved = await save(filename, new Uint8Array(await blob.arrayBuffer()));
    return typeof saved === "string" && saved ? saved : null;
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return filename;
}

export async function saveBeside(directory: string, blob: Blob, filename: string): Promise<boolean> {
  const beside = typeof window !== "undefined" ? window.kiln?.saveBeside : undefined;
  if (beside && directory) {
    const saved = await beside(directory, filename, new Uint8Array(await blob.arrayBuffer()));
    if (saved) return true;
  }
  return downloadBlob(blob, filename);
}

export function directoryOfSave(filePath: string): string {
  const slash = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  return slash > 0 ? filePath.slice(0, slash) : "";
}
