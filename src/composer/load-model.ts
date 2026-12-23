import { DoubleSide, FrontSide, Group, LoadingManager, Mesh, MeshStandardMaterial, Points, PointsMaterial, SRGBColorSpace, Texture, type Object3D } from "three";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { MTLLoader } from "three/addons/loaders/MTLLoader.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/addons/loaders/DRACOLoader.js";
import { PLYLoader } from "three/addons/loaders/PLYLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { bundleFiles, extensionOf, relPath, type Bundle, type GltfBundle, type ObjBundle, type PlyBundle } from "@/composer/files";
import {
  UserError,
  formatBytes,
  formatCount,
  hostLimits,
} from "@/composer/format";
import {
  convertMaterials,
  countPoints,
  countTriangles,
  detachBlobImages,
  diffuseMapUsable,
  disposeUntracked,
  downscaleTextures,
  dropResolvedTextureWarnings,
  fitPointSize,
  isMesh,
  materialsOf,
  prepareGeometry,
  rememberTextureFile,
  swatchOf,
  tagTextures,
  texturesOf,
  thinPoints,
  waitForTextures,
} from "@/composer/materials";
import { prepareRoot } from "@/composer/transform";
import { censusObj, emptyObjMessage, prepareObjText } from "@/composer/obj-text";
import { parseShiftedObj, stabilizeLoaded } from "@/composer/rebase";
import { trimEmptySurfaces } from "@/composer/trim";
import { decimateObjFile, decimateObject, decimateTargetFor } from "@/composer/decimate-obj";
import { decimateGltfBundle } from "@/composer/decimate-gltf";
import { MISSING_RESOURCE_URL, findPackedFile, localResourceUrl } from "@/composer/local-url";
import type { LoadOptions, PreparedModel, ProgressUpdate } from "@/composer/types";

type Piece = Omit<PreparedModel, "object" | "importPosition"> & { object: Group };

function fileKey(url: string): { full: string; base: string } {
  let clean = url.split("?")[0]?.split("#")[0]?.replaceAll("\\", "/") ?? url;
  try {
    clean = decodeURIComponent(clean);
  } catch {
    // Keep the raw URL if it isn't valid encoding.
  }
  clean = clean.toLowerCase();
  const base = clean.split("/").pop() ?? clean;
  return { full: clean, base };
}

function folderLabel(bundle: Bundle): string {
  const parts = bundle.folder.split("/").filter(Boolean);
  const fileName = bundle.kind === "obj" ? bundle.obj.name : bundle.file.name;
  return parts[parts.length - 1] || stem(fileName);
}

function stem(name: string): string {
  const base = name.split("/").pop() ?? name;
  const index = base.lastIndexOf(".");
  return index >= 0 ? base.slice(0, index) : base;
}

async function readText(file: File, onChunk: (ratio: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onprogress = (event) => {
      const total = event.lengthComputable ? event.total : file.size;
      onChunk(total > 0 ? event.loaded / total : 0);
    };
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new UserError(`Could not read ${file.name}.`));
    reader.readAsText(file);
  });
}

async function loadBundle(
  bundle: ObjBundle,
  options: LoadOptions,
  onProgress: (progress: ProgressUpdate) => void,
): Promise<Piece> {
  const warnings: string[] = [];
  const limits = hostLimits();
  const decimateTarget = decimateTargetFor(options.decimate, bundle.obj.size);
  const streamDecimate = decimateTarget != null && bundle.obj.size > limits.warnObj;
  if (bundle.obj.size > limits.maxObj && decimateTarget == null) {
    throw new UserError(
      `${bundle.obj.name} is ${formatBytes(bundle.obj.size)}. That is past what Kiln will load in one piece. Set Decimate large scans to Auto or 1 million and load it again.`,
    );
  }
  if (bundle.obj.size > limits.warnObj && !streamDecimate) {
    warnings.push(
      `${bundle.obj.name} is ${formatBytes(bundle.obj.size)}. If this freezes or crashes, set Decimate large scans to 1 million and load it again.`,
    );
  }
  if (!bundle.mtl) warnings.push("No MTL file found. Using a neutral material.");
  if (bundle.tiffNames.length > 0) {
    warnings.push(
      `Skipped TIFF texture${bundle.tiffNames.length > 1 ? "s" : ""} (${bundle.tiffNames.slice(0, 3).join(", ")}). Re-export as PNG or JPEG.`,
    );
  }

  const blobUrls: string[] = [];
  const blobToName = new Map<string, string>();
  const nameToBlob = new Map<string, string>();
  for (const texture of bundle.textures) {
    const url = URL.createObjectURL(texture);
    blobUrls.push(url);
    rememberResource(texture, url, nameToBlob, blobToName);
  }

  const manager = new LoadingManager();
  const missing = new Set<string>();
  const ownBlobs = new Set(blobUrls);
  manager.setURLModifier((url) => {
    const local = localResourceUrl(url, (candidate) => lookupResource(candidate, nameToBlob), ownBlobs);
    if (local === MISSING_RESOURCE_URL) missing.add(fileKey(url).base || "texture");
    return local;
  });
  manager.onError = (url) => {
    missing.add(fileKey(url).base || url);
  };

  let parsed: Group | null = null;
  let creator: MTLLoader.MaterialCreator | null = null;
  let declaredMaterials: string[] = [];
  try {
    const objLoader = new OBJLoader(manager);
    if (bundle.mtl) {
      onProgress({ title: "Reading materials…", detail: bundle.mtl.name, progress: 0.18 });
      try {
        const mtlText = await bundle.mtl.text();
        declaredMaterials = [...mtlText.matchAll(/^newmtl\s+(.+)$/gim)].map((match) => match[1]?.trim() ?? "").filter(Boolean);
        const kd = mtlText.match(/^\s*kd\s+([0-9.]+)/im);
        const normalizeRGB = kd ? Number(kd[1]) > 1 : false;
        const mtlLoader = new MTLLoader(manager);
        mtlLoader.setMaterialOptions({
          ignoreZeroRGBs: true,
          normalizeRGB,
          side: options.doubleSide ? DoubleSide : FrontSide,
        });
        const creatorParsed: MTLLoader.MaterialCreator = mtlLoader.parse(mtlText, "");
        creatorParsed.preload();
        creator = creatorParsed;
        objLoader.setMaterials(creatorParsed);
      } catch {
        warnings.push(`${bundle.mtl.name} could not be read. Using a neutral material.`);
      }
    }

    const streamFull = decimateTarget == null && bundle.obj.size > 200 * 1024 * 1024;
    if ((streamDecimate && decimateTarget != null) || streamFull) {
      const decimated = await decimateObjFile(
        bundle.obj,
        decimateTarget ?? Number.MAX_SAFE_INTEGER,
        onProgress,
        streamFull,
      );
      parsed = decimated.object;
      for (const note of decimated.notes) warnings.push(note);
      if (creator) assignMtl(parsed, creator, declaredMaterials);
    } else {
      onProgress({
        title: "Reading geometry…",
        detail: `${bundle.obj.name} · ${formatBytes(bundle.obj.size)}`,
        progress: 0.28,
      });
      const raw = await readText(bundle.obj, (ratio) => {
        onProgress({
          title: "Reading geometry…",
          detail: `${bundle.obj.name} · ${Math.round(ratio * 100)}%`,
          progress: 0.28 + ratio * 0.34,
        });
      });
      const text = prepareObjText(raw);

      onProgress({
        title: "Parsing geometry…",
        detail: "Large scans can freeze the page for a moment.",
        progress: 0.66,
      });
      await nextFrame();
      await nextFrame();

      try {
        const shifted = parseShiftedObj(objLoader, text);
        parsed = shifted.object;
        for (const note of shifted.notes) warnings.push(note);
      } catch (err) {
        const reason = err instanceof Error ? err.message : "The parser failed.";
        throw new UserError(
          `Could not parse ${bundle.obj.name} (${formatBytes(bundle.obj.size)}). ${reason} Try a simplified or decimated OBJ.`,
        );
      }
      if (countTriangles(parsed) <= 0) {
        throw new UserError(emptyObjMessage(bundle.obj.name, censusObj(text)));
      }
    }

    parsed.name = stem(bundle.obj.name);
    onProgress({ title: "Loading textures…", detail: bundle.obj.name, progress: 0.78 });
    await waitForTextures(parsed);
    tagTextures(parsed, blobToName);
    convertMaterials(parsed, options.doubleSide, warnings);
    await rescuePhotoMaps(parsed, bundle.textures, missing, warnings, true, blobUrls, nameToBlob, blobToName);
    for (const name of missing) {
      if (!warnings.some((warning) => warning.includes(name))) {
        warnings.push(`Missing texture ${name}. Put the JPG or PNG beside the OBJ and open the folder again.`);
      }
    }

    if (!streamDecimate && decimateTarget != null) {
      const before = countTriangles(parsed);
      if (before > decimateTarget) {
        onProgress({
          title: "Decimating the scan…",
          detail: `${formatCount(before)} triangles → ${formatCount(decimateTarget)}`,
          progress: 0.84,
        });
        await nextFrame();
        const after = decimateObject(parsed, decimateTarget);
        warnings.push(
          `Decimated ${bundle.obj.name} from ${formatCount(before)} triangles to ${formatCount(after)}. Textures are unchanged.`,
        );
      }
    }

    await finishTrim(parsed, warnings, onProgress);
    const triangles = countTriangles(parsed);
    if (triangles <= 0) {
      throw new UserError(`${bundle.obj.name} did not contain any triangles. It may be empty, or only points and lines.`);
    }
    prepareGeometry(parsed);
    if (options.lowMemory) {
      onProgress({ title: "Reducing textures…", detail: "Low-memory mode caps images at 1024.", progress: 0.9 });
      await downscaleTextures(parsed, 1024);
    }

    const uniqueWarnings = dropResolvedTextureWarnings(parsed, [...new Set(warnings)]);
    return {
      name: stem(bundle.obj.name),
      folder: folderLabel(bundle),
      fileNames: [bundle.obj.name, bundle.mtl?.name, ...bundle.textures.map((file) => file.name)].filter(
        (name): name is string => Boolean(name),
      ),
      object: parsed,
      triangles,
      bytes: bundle.obj.size + (bundle.mtl?.size ?? 0) + bundle.textures.reduce((sum, file) => sum + file.size, 0),
      warnings: uniqueWarnings,
      swatch: swatchOf(parsed),
    };
  } catch (err) {
    if (parsed) disposeUntracked(parsed);
    if (err instanceof UserError) throw err;
    const text = err instanceof Error ? err.message : "The model could not be loaded.";
    if (/memory|allocation|out of/i.test(text)) {
      throw new UserError(
        `The browser ran out of memory while loading ${bundle.obj.name} (${formatBytes(bundle.obj.size)}). Turn on low-memory mode or use a lighter OBJ.`,
      );
    }
    throw new UserError(text);
  } finally {
    if (parsed) await detachBlobImages(parsed);
    releaseBlobUrls(blobUrls, parsed);
  }
}

function assignMtl(root: Group, creator: MTLLoader.MaterialCreator, declared: string[]) {
  root.traverse((obj) => {
    if (!isMesh(obj)) return;
    const current = obj.material;
    const named = Array.isArray(current) ? current : [current];
    const next = named.map((material) => {
      const wanted = material.name && material.name !== "kiln-default" ? material.name : declared.length === 1 ? declared[0] : "";
      if (!wanted) return material;
      try {
        return creator.create(wanted) ?? material;
      } catch {
        return material;
      }
    });
    const first = next[0];
    obj.material = next.length === 1 && first ? first : next;
  });
}

function nextFrame() {
  return new Promise<void>((resolve) => {
    requestAnimationFrame(() => resolve());
  });
}

async function finishTrim(
  parsed: Object3D,
  warnings: string[],
  onProgress: (progress: ProgressUpdate) => void,
) {
  onProgress({
    title: "Trimming empty texture…",
    detail: "Blank padding is dropped instead of being filled in.",
    progress: 0.86,
  });
  await nextFrame();
  const stats = await trimEmptySurfaces(parsed, {
    onProgress: (progress) => onProgress({ ...progress, progress: 0.86 + (progress.progress ?? 0) * 0.04 }),
  });
  if (stats.removed > 0) {
    warnings.push(
      `Removed ${formatCount(stats.removed)} triangles of empty texture padding.`,
    );
  } else if (stats.cutout) {
    warnings.push("Transparent texture areas are cut out instead of being filled with a flat color.");
  }
  if (stats.skipped) {
    warnings.push(
      stats.removed > 0
        ? "Some flat padding was left because it covers most of the scan. Use Trim empty to drop it anyway."
        : "Most of the surface looks like empty texture padding. Use Trim empty if the grey sheets should go.",
    );
  }
}

let dracoLoader: DRACOLoader | null = null;

function sharedDraco(): DRACOLoader {
  if (!dracoLoader) dracoLoader = new DRACOLoader();
  return dracoLoader;
}

function readBuffer(file: File, onChunk: (ratio: number) => void): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onprogress = (event) => {
      const total = event.lengthComputable ? event.total : file.size;
      onChunk(total > 0 ? event.loaded / total : 0);
    };
    reader.onload = () => {
      const result = reader.result;
      if (result instanceof ArrayBuffer) resolve(result);
      else reject(new UserError(`Could not read ${file.name}.`));
    };
    reader.onerror = () => reject(reader.error ?? new UserError(`Could not read ${file.name}.`));
    reader.readAsArrayBuffer(file);
  });
}

function rememberResource(file: File, url: string, nameToBlob: Map<string, string>, blobToName: Map<string, string>) {
  blobToName.set(url, file.name);
  const rel = relPath(file).replaceAll("\\", "/").replace(/^\/+/, "").toLowerCase();
  nameToBlob.set(rel, url);
  nameToBlob.set(rel.replace(/^\.\//, ""), url);
  const base = rel.split("/").pop();
  if (base) nameToBlob.set(base, url);
  const stem = base?.replace(/\.(png|jpe?g|webp|tif|tiff)$/i, "");
  if (stem && stem !== base && !nameToBlob.has(stem)) nameToBlob.set(stem, url);
}

function lookupResource(url: string, nameToBlob: Map<string, string>): string | undefined {
  if (url.startsWith("data:") || url.startsWith("blob:")) return url;
  const key = fileKey(url);
  const tail = key.full.replace(/^\.\//, "");
  const direct = nameToBlob.get(key.full) ?? nameToBlob.get(tail) ?? nameToBlob.get(key.base);
  if (direct) return direct;
  for (const [name, blob] of nameToBlob) {
    if (name.endsWith(`/${tail}`) || tail.endsWith(`/${name}`)) return blob;
  }
  return findPackedFile(url, nameToBlob);
}

const PHOTO_EXT = new Set(["png", "jpg", "jpeg", "webp"]);

function isUtilityMap(name: string): boolean {
  return /normal|nrm|rough|metal|occlusion|(^|[^a-z])ao([^a-z]|$)|bump|spec|disp|height|emiss|orm/.test(name.toLowerCase());
}

function choosePhoto(files: File[], missing: string[]): File | null {
  const images = files.filter((file) => PHOTO_EXT.has(extensionOf(file)));
  if (images.length === 0) return null;
  const stems = new Set(missing.map((name) => name.toLowerCase().replace(/\.(png|jpe?g|webp|tif|tiff)$/i, "")));
  const named = images.find((file) => stems.has(file.name.toLowerCase().replace(/\.(png|jpe?g|webp)$/i, "")));
  if (named) return named;
  const photos = images.filter((file) => !isUtilityMap(file.name));
  const pool = photos.length > 0 ? photos : images;
  if (pool.length === 1) return pool[0] ?? null;
  const albedo = pool.filter((file) => /albedo|diffuse|basecolor|base_color|color/.test(file.name.toLowerCase()));
  return albedo.length === 1 ? (albedo[0] ?? null) : null;
}

async function textureFromFile(file: File, flipY: boolean): Promise<Texture> {
  const url = URL.createObjectURL(file);
  const image = new Image();
  image.src = url;
  try {
    await image.decode();
  } catch {
    URL.revokeObjectURL(url);
    throw new Error(`Could not read ${file.name}.`);
  }
  const texture = new Texture(image);
  texture.name = file.name;
  texture.colorSpace = SRGBColorSpace;
  texture.flipY = flipY;
  texture.needsUpdate = true;
  texture.userData.blobUrl = url;
  return texture;
}

async function rescuePhotoMaps(
  root: Object3D,
  files: File[],
  missing: Set<string>,
  warnings: string[],
  flipY: boolean,
  blobUrls: string[],
  nameToBlob: Map<string, string>,
  blobToName: Map<string, string>,
) {
  let needs = false;
  root.traverse((obj) => {
    if (!isMesh(obj) || needs) return;
    for (const material of materialsOf(obj)) {
      const standard = material as MeshStandardMaterial;
      if (!standard.isMeshStandardMaterial) continue;
      if (!diffuseMapUsable(standard.map)) needs = true;
    }
  });
  if (!needs) return;
  const file = choosePhoto(files, [...missing]);
  if (!file) return;
  let texture: Texture;
  try {
    texture = await textureFromFile(file, flipY);
  } catch {
    return;
  }
  const url = String(texture.userData.blobUrl ?? "");
  if (url) {
    blobUrls.push(url);
    rememberResource(file, url, nameToBlob, blobToName);
  }
  root.traverse((obj) => {
    if (!isMesh(obj)) return;
    for (const material of materialsOf(obj)) {
      const standard = material as MeshStandardMaterial;
      if (!standard.isMeshStandardMaterial || diffuseMapUsable(standard.map)) continue;
      standard.map = texture;
      standard.color.set(0xffffff);
      standard.needsUpdate = true;
    }
  });
  warnings.push(`Attached ${file.name} as the photo texture.`);
  for (const name of [...missing]) {
    const stem = name.toLowerCase().replace(/\.(png|jpe?g|webp|tif|tiff)$/i, "");
    if (stem && file.name.toLowerCase().includes(stem)) missing.delete(name);
  }
}

function releaseBlobUrls(urls: string[], root: Object3D | null) {
  const live = new Set<string>();
  root?.traverse((obj) => {
    if (!isMesh(obj)) return;
    for (const material of materialsOf(obj)) {
      for (const texture of texturesOf(material)) {
        const image = texture.image as HTMLImageElement | HTMLCanvasElement | undefined;
        if (image instanceof HTMLImageElement && image.src.startsWith("blob:")) live.add(image.src);
        else if (!(image instanceof HTMLCanvasElement)) {
          const kept = texture.userData.blobUrl;
          if (typeof kept === "string") live.add(kept);
        }
      }
    }
  });
  for (const url of urls) {
    if (!live.has(url)) URL.revokeObjectURL(url);
  }
}

function gltfFailure(file: File, err: unknown): UserError {
  const reason = err instanceof Error ? err.message : "The parser failed.";
  if (/draco/i.test(reason)) {
    return new UserError(
      `${file.name} uses Draco compression and could not be decoded. Re-export it as a standard GLB or glTF.`,
    );
  }
  if (/ktx2|basis/i.test(reason)) {
    return new UserError(`${file.name} uses KTX2 textures. Re-export it with PNG or JPEG images.`);
  }
  if (/unsupported asset|version/i.test(reason)) {
    return new UserError(`${file.name} isn’t glTF 2.0. Kiln reads glTF 2.0 and GLB.`);
  }
  if (/could not load|failed to load|not found|404/i.test(reason)) {
    return new UserError(
      `${file.name} points at a file that isn’t in the drop. Include the .bin and the PNG or JPEG textures beside the .gltf.`,
    );
  }
  return new UserError(`Could not parse ${file.name} (${formatBytes(file.size)}). ${reason}`);
}

function dropRigs(root: Object3D) {
  const extras: Object3D[] = [];
  root.traverse((obj) => {
    const node = obj as Object3D & { isLight?: boolean; isCamera?: boolean };
    if (node.isLight || node.isCamera) extras.push(obj);
  });
  for (const extra of extras) extra.parent?.remove(extra);
}

async function loadGltf(
  bundle: GltfBundle,
  options: LoadOptions,
  onProgress: (progress: ProgressUpdate) => void,
): Promise<Piece> {
  const warnings: string[] = [];
  const file = bundle.file;
  const heaviest = Math.max(file.size, ...bundle.resources.map((resource) => resource.size));
  const limits = hostLimits();
  const decimateTarget = decimateTargetFor(options.decimate, heaviest);
  const streamDecimate = decimateTarget != null && heaviest > limits.maxObj;
  if (heaviest > limits.maxObj && decimateTarget == null) {
    throw new UserError(
      `${file.name} is ${formatBytes(heaviest)}. That is past what Kiln will load in one piece. Set Decimate large scans to Auto or 1 million and load it again.`,
    );
  }
  if (heaviest > limits.warnObj && !streamDecimate && decimateTarget == null) {
    warnings.push(
      `${file.name} is ${formatBytes(heaviest)}. If this freezes or crashes, set Decimate large scans to 1 million and load it again.`,
    );
  }
  if (bundle.tiffNames.length > 0) {
    warnings.push(
      `Skipped TIFF texture${bundle.tiffNames.length > 1 ? "s" : ""} (${bundle.tiffNames.slice(0, 3).join(", ")}). Re-export as PNG or JPEG.`,
    );
  }

  const blobUrls: string[] = [];
  const blobToName = new Map<string, string>();
  const nameToBlob = new Map<string, string>();
  for (const resource of bundle.resources) {
    const url = URL.createObjectURL(resource);
    blobUrls.push(url);
    rememberResource(resource, url, nameToBlob, blobToName);
  }

  const manager = new LoadingManager();
  const missing = new Set<string>();
  const ownBlobs = new Set(blobUrls);
  manager.setURLModifier((url) => {
    const local = localResourceUrl(url, (candidate) => lookupResource(candidate, nameToBlob), ownBlobs);
    if (local === MISSING_RESOURCE_URL) missing.add(fileKey(url).base || "resource");
    return local;
  });
  manager.onError = (url) => {
    missing.add(fileKey(url).base || url);
  };

  let parsed: Group | null = null;
  try {
    if (streamDecimate && decimateTarget != null) {
      const decimated = await decimateGltfBundle(file, bundle.resources, decimateTarget, onProgress);
      parsed = decimated.object;
      parsed.name = stem(file.name);
      for (const note of decimated.notes) warnings.push(note);
      for (const note of stabilizeLoaded(parsed)) warnings.push(note);
      await waitForTextures(parsed);
      convertMaterials(parsed, options.doubleSide, warnings);
    } else {
    onProgress({
      title: "Reading model…",
      detail: `${file.name} · ${formatBytes(file.size)}`,
      progress: 0.28,
    });
    const buffer = await readBuffer(file, (ratio) => {
      onProgress({
        title: "Reading model…",
        detail: `${file.name} · ${Math.round(ratio * 100)}%`,
        progress: 0.28 + ratio * 0.28,
      });
    });

    onProgress({
      title: "Parsing glTF…",
      detail: "Large files can freeze the page for a moment.",
      progress: 0.62,
    });
    await nextFrame();
    await nextFrame();

    const loader = new GLTFLoader(manager);
    loader.setMeshoptDecoder(MeshoptDecoder);
    if (typeof Worker !== "undefined") loader.setDRACOLoader(sharedDraco());
    let animations = 0;
    try {
      const gltf = await loader.parseAsync(buffer, "");
      parsed = gltf.scene;
      animations = gltf.animations?.length ?? 0;
    } catch (err) {
      throw gltfFailure(file, err);
    }

    parsed.name = stem(file.name);
    dropRigs(parsed);
    for (const note of stabilizeLoaded(parsed)) warnings.push(note);
    if (animations > 0) {
      warnings.push("Animation clips were left out. The model is placed as a still mesh.");
    }

    onProgress({ title: "Loading textures…", detail: file.name, progress: 0.78 });
    await waitForTextures(parsed);
    tagTextures(parsed, blobToName);
    convertMaterials(parsed, options.doubleSide, warnings);
    await rescuePhotoMaps(parsed, bundle.resources, missing, warnings, false, blobUrls, nameToBlob, blobToName);
    for (const name of missing) {
      if (!warnings.some((warning) => warning.includes(name))) {
        warnings.push(`Missing ${name}. Put the JPG or PNG beside the model and open the folder again.`);
      }
    }

    const decimateTarget = decimateTargetFor(options.decimate, file.size);
    if (decimateTarget != null) {
      const before = countTriangles(parsed);
      if (before > decimateTarget) {
        onProgress({
          title: "Decimating the scan…",
          detail: `${formatCount(before)} triangles → ${formatCount(decimateTarget)}`,
          progress: 0.84,
        });
        await nextFrame();
        const after = decimateObject(parsed, decimateTarget);
        warnings.push(
          `Decimated ${file.name} from ${formatCount(before)} triangles to ${formatCount(after)}. Textures are unchanged.`,
        );
      }
    }
    }

    await finishTrim(parsed, warnings, onProgress);
    const triangles = countTriangles(parsed);
    const points = countPoints(parsed);
    if (triangles <= 0 && points <= 0) {
      throw new UserError(`${file.name} did not contain any triangles. It may be empty, or only lines.`);
    }
    if (points > 0) {
      const thinned = thinPoints(parsed, 4_000_000);
      fitPointSize(parsed);
      if (thinned.before > thinned.after) {
        warnings.push(`Point cloud. Drawing ${formatCount(thinned.after)} of ${formatCount(thinned.before)} points. It stays in the scene with any mesh.`);
      } else if (triangles <= 0) {
        warnings.push(`Point cloud, ${formatCount(points)} points. It stays in the scene with any mesh.`);
      }
    }
    prepareGeometry(parsed);
    if (options.lowMemory) {
      onProgress({ title: "Reducing textures…", detail: "Low-memory mode caps images at 1024.", progress: 0.9 });
      await downscaleTextures(parsed, 1024);
    }

    return {
      name: stem(file.name),
      folder: folderLabel(bundle),
      fileNames: [file.name, ...bundle.resources.map((resource) => resource.name)],
      object: parsed,
      triangles,
      bytes: file.size + bundle.resources.reduce((sum, resource) => sum + resource.size, 0),
      warnings: dropResolvedTextureWarnings(parsed, [...new Set(warnings)]),
      swatch: swatchOf(parsed),
    };
  } catch (err) {
    if (parsed) disposeUntracked(parsed);
    if (err instanceof UserError) throw err;
    const text = err instanceof Error ? err.message : "The model could not be loaded.";
    if (/memory|allocation|out of/i.test(text)) {
      throw new UserError(
        `The browser ran out of memory while loading ${file.name} (${formatBytes(file.size)}). Turn on low-memory mode or use a lighter file.`,
      );
    }
    throw new UserError(text);
  } finally {
    if (parsed) await detachBlobImages(parsed);
    releaseBlobUrls(blobUrls, parsed);
  }
}

async function loadPly(
  bundle: PlyBundle,
  options: LoadOptions,
  onProgress: (progress: ProgressUpdate) => void,
): Promise<Piece> {
  const warnings: string[] = [];
  const file = bundle.file;
  onProgress({ title: "Reading PLY…", detail: file.name, progress: 0.2 });
  const buffer = await file.arrayBuffer();
  onProgress({ title: "Parsing PLY…", detail: file.name, progress: 0.55 });
  await nextFrame();
  let geometry;
  try {
    geometry = new PLYLoader().parse(buffer);
  } catch (err) {
    const reason = err instanceof Error ? err.message : "The parser failed.";
    throw new UserError(`Could not parse ${file.name}. ${reason}`);
  }
  const position = geometry.getAttribute("position");
  if (!position || position.count === 0) throw new UserError(`${file.name} has no points.`);
  const cloud = !geometry.getIndex() || geometry.getIndex()!.count < 3;
  if (cloud) {
    const sourceCount = position.count;
    const parsed = new Group();
    parsed.name = stem(file.name);
    const material = new PointsMaterial({
      color: 0xffffff,
      size: 0.01,
      sizeAttenuation: true,
      vertexColors: Boolean(geometry.getAttribute("color")),
    });
    const points = new Points(geometry, material);
    points.name = parsed.name;
    parsed.add(points);
    const thinned = thinPoints(parsed, 4_000_000);
    const kept = thinned.after;
    for (const note of stabilizeLoaded(parsed)) warnings.push(note);
    fitPointSize(parsed);
    prepareGeometry(parsed);
    if (sourceCount > kept) {
      warnings.push(`Point cloud. Drawing ${formatCount(kept)} of ${formatCount(sourceCount)} points. It stays in the scene with any mesh.`);
    } else {
      warnings.push(`Point cloud, ${formatCount(kept)} points. It stays in the scene with any mesh.`);
    }
    return {
      name: stem(file.name),
      folder: folderLabel(bundle),
      fileNames: [file.name, ...bundle.textures.map((texture) => texture.name)],
      object: parsed,
      triangles: 0,
      bytes: file.size + bundle.textures.reduce((sum, texture) => sum + texture.size, 0),
      warnings: [...new Set(warnings)],
      swatch: "#d7d2c8",
    };
  }
  if (!geometry.getAttribute("normal")) geometry.computeVertexNormals();
  const material = new MeshStandardMaterial({
    name: stem(file.name),
    color: 0xffffff,
    roughness: 1,
    metalness: 0,
    side: options.doubleSide ? DoubleSide : FrontSide,
    vertexColors: Boolean(geometry.getAttribute("color")),
  });
  const mesh = new Mesh(geometry, material);
  mesh.name = stem(file.name);
  const parsed = new Group();
  parsed.name = mesh.name;
  parsed.add(mesh);
  for (const note of stabilizeLoaded(parsed)) warnings.push(note);

  if (geometry.getAttribute("uv")) {
    const photo = choosePhoto(bundle.textures, [stem(file.name)]);
    if (photo) {
      try {
        const texture = await textureFromFile(photo, true);
        rememberTextureFile(texture, photo.name);
        material.map = texture;
        material.vertexColors = false;
        material.needsUpdate = true;
      } catch {
        warnings.push(`Could not read ${photo.name}.`);
      }
    }
  }
  if (material.vertexColors) warnings.push("Using the color stored on each vertex. This PLY has no separate photo.");

  await finishTrim(parsed, warnings, onProgress);
  const triangles = countTriangles(parsed);
  if (triangles <= 0) {
    geometry.dispose();
    throw new UserError(`${file.name} did not contain any triangles.`);
  }
  prepareGeometry(parsed);
  if (options.lowMemory) {
    onProgress({ title: "Reducing textures…", detail: "Low-memory mode caps images at 1024.", progress: 0.9 });
    await downscaleTextures(parsed, 1024);
  }
  return {
    name: stem(file.name),
    folder: folderLabel(bundle),
    fileNames: [file.name, ...bundle.textures.map((texture) => texture.name)],
    object: parsed,
    triangles,
    bytes: file.size + bundle.textures.reduce((sum, texture) => sum + texture.size, 0),
    warnings: [...new Set(warnings)],
    swatch: swatchOf(parsed),
  };
}

export async function loadFiles(
  files: File[],
  options: LoadOptions,
  onProgress: (progress: ProgressUpdate) => void,
  onReadyToParse?: () => void,
): Promise<PreparedModel[]> {
  onProgress({ title: "Pairing files…", progress: 0.05 });
  const bundles = await bundleFiles(files);
  onReadyToParse?.();
  const pieces: Piece[] = [];
  for (let index = 0; index < bundles.length; index += 1) {
    const bundle = bundles[index];
    if (!bundle) continue;
    const prefix = bundles.length > 1 ? ` (${index + 1}/${bundles.length})` : "";
    const piece =
      bundle.kind === "gltf"
        ? await loadGltf(bundle, options, (progress) => {
            onProgress({ ...progress, title: `${progress.title}${prefix}` });
          })
        : bundle.kind === "ply"
          ? await loadPly(bundle, options, (progress) => {
              onProgress({ ...progress, title: `${progress.title}${prefix}` });
            })
          : await loadBundle(bundle, options, (progress) => {
              onProgress({ ...progress, title: `${progress.title}${prefix}` });
            });
    pieces.push(piece);
  }

  const wrap = (piece: Piece, source: Group): PreparedModel => {
    const prepared = prepareRoot(source, options.place);
    prepared.root.name = piece.name;
    return { ...piece, object: prepared.root, importPosition: prepared.importPosition };
  };

  if (options.groupAsOne) {
    const source = new Group();
    const warnings = [...new Set(pieces.flatMap((piece) => piece.warnings))];
    if (pieces.length === 1 && pieces[0]) return [wrap(pieces[0], pieces[0].object)];
    for (const piece of pieces) source.add(piece.object);
    const name = pieces[0]?.folder || "scan";
    return [
      wrap(
        {
          name,
          folder: pieces[0]?.folder || "Drop",
          fileNames: pieces.flatMap((piece) => piece.fileNames),
          object: source,
          triangles: pieces.reduce((sum, piece) => sum + piece.triangles, 0),
          bytes: pieces.reduce((sum, piece) => sum + piece.bytes, 0),
          warnings,
          swatch: pieces[0]?.swatch || "#9a9186",
        },
        source,
      ),
    ];
  }

  return pieces.map((piece) => wrap(piece, piece.object));
}
