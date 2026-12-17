import { UserError } from "@/composer/format";

const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "webp"]);
const KEEP_EXT = new Set(["obj", "mtl", "glb", "gltf", "ply", "bin", "png", "jpg", "jpeg", "webp", "tif", "tiff"]);
const MAX_DROP_FILES = 800;
const paths = new WeakMap<File, string>();

export function setPath(file: File, path: string) {
  paths.set(file, path.replace(/^\/+/, ""));
}

export function relPath(file: File): string {
  const custom = paths.get(file);
  if (custom) return custom;
  if (file.webkitRelativePath) return file.webkitRelativePath;
  return file.name;
}

export function extensionOf(file: File): string {
  const name = file.name.toLowerCase();
  const index = name.lastIndexOf(".");
  return index >= 0 ? name.slice(index + 1) : "";
}

function ignored(file: File): boolean {
  const path = relPath(file).toLowerCase();
  return path.includes("__macosx/") || file.name.startsWith("._") || file.name.toLowerCase() === ".ds_store";
}

function directoryOf(path: string): string {
  const parts = path.split("/").filter(Boolean);
  parts.pop();
  return parts.join("/");
}

function stem(name: string): string {
  const base = name.split("/").pop() ?? name;
  const index = base.lastIndexOf(".");
  return (index >= 0 ? base.slice(0, index) : base).toLowerCase();
}

export type ObjBundle = {
  kind: "obj";
  obj: File;
  mtl?: File;
  textures: File[];
  folder: string;
  tiffNames: string[];
};

export type GltfBundle = {
  kind: "gltf";
  file: File;
  resources: File[];
  folder: string;
  tiffNames: string[];
};

export type PlyBundle = {
  kind: "ply";
  file: File;
  textures: File[];
  folder: string;
  tiffNames: string[];
};

export type Bundle = ObjBundle | GltfBundle | PlyBundle;

function explainEmpty(files: File[]): string {
  const extensions = new Set(files.map(extensionOf));
  if (extensions.has("bin") && !extensions.has("gltf") && !extensions.has("glb")) {
    return "A .bin file belongs to a glTF. Drop the .gltf together with its .bin and textures.";
  }
  if (["fbx", "stl", "usdz", "abc"].some((ext) => extensions.has(ext))) {
    return "That looks like a scan, but Kiln reads OBJ, PLY, GLB, and glTF. Export one of those from your scanner.";
  }
  if (extensions.has("tif") || extensions.has("tiff")) {
    return "TIFF textures can’t be decoded in the browser. Re-export the scan as OBJ, GLB, or glTF with PNG or JPEG.";
  }
  return "No model in that drop. Include an OBJ, PLY, GLB, or glTF, plus PNG, JPEG, or WebP textures if they sit beside it.";
}

function parseMtllib(head: string): string | null {
  const match = head.match(/^\s*mtllib\s+(.+)$/im);
  return match?.[1]?.trim().replaceAll("\\", "/") ?? null;
}

function pickNearby(anchor: File, count: number, pool: File[]): File[] {
  if (count === 1) return pool;
  const dir = directoryOf(relPath(anchor));
  const inTree = pool.filter((file) => {
    const fileDir = directoryOf(relPath(file));
    return (
      fileDir === dir ||
      (dir && fileDir.startsWith(`${dir}/`)) ||
      (fileDir && dir.startsWith(`${fileDir}/`))
    );
  });
  return inTree.length > 0 ? inTree : pool.filter((file) => directoryOf(relPath(file)) === dir);
}

export async function bundleFiles(files: File[]): Promise<Bundle[]> {
  const usable = files.filter((file) => !ignored(file) && KEEP_EXT.has(extensionOf(file)));
  if (usable.length > MAX_DROP_FILES) {
    throw new UserError("That drop has more than 800 model files. Drop one scan folder at a time.");
  }
  const objs = usable.filter((file) => extensionOf(file) === "obj");
  const gltfs = usable.filter((file) => {
    const ext = extensionOf(file);
    return ext === "glb" || ext === "gltf";
  });
  const plys = usable.filter((file) => extensionOf(file) === "ply");
  if (objs.length === 0 && gltfs.length === 0 && plys.length === 0) throw new UserError(explainEmpty(usable));

  const mtls = usable.filter((file) => extensionOf(file) === "mtl");
  const images = usable.filter((file) => IMAGE_EXT.has(extensionOf(file)));
  const bins = usable.filter((file) => extensionOf(file) === "bin");
  const tiffs = usable.filter((file) => {
    const ext = extensionOf(file);
    return ext === "tif" || ext === "tiff";
  });
  const tiffNames = tiffs.map((file) => file.name);

  const bundles: Bundle[] = [];
  for (const obj of objs) {
    const dir = directoryOf(relPath(obj));
    let mtllib: string | null = null;
    try {
      mtllib = parseMtllib(await obj.slice(0, 32768).text());
    } catch {
      mtllib = null;
    }
    let mtl: File | undefined;
    if (mtllib) {
      const wanted = mtllib.toLowerCase();
      const wantedBase = (wanted.split("/").pop() ?? wanted).toLowerCase();
      mtl = mtls.find((file) => {
        const rel = relPath(file).toLowerCase();
        return rel === wanted || rel.endsWith(`/${wanted}`) || file.name.toLowerCase() === wantedBase;
      });
    }
    if (!mtl) {
      const sameDir = mtls.filter((file) => directoryOf(relPath(file)) === dir);
      const objStem = stem(obj.name);
      mtl = sameDir.find((file) => stem(file.name) === objStem) ?? (sameDir.length === 1 ? sameDir[0] : undefined);
    }
    bundles.push({
      kind: "obj",
      obj,
      mtl,
      textures: pickNearby(obj, objs.length, images),
      folder: dir || "Drop",
      tiffNames,
    });
  }

  for (const file of gltfs) {
    const dir = directoryOf(relPath(file));
    bundles.push({
      kind: "gltf",
      file,
      resources: pickNearby(file, gltfs.length, [...bins, ...images]),
      folder: dir || "Drop",
      tiffNames,
    });
  }
  for (const file of plys) {
    const dir = directoryOf(relPath(file));
    bundles.push({
      kind: "ply",
      file,
      textures: pickNearby(file, plys.length, images),
      folder: dir || "Drop",
      tiffNames,
    });
  }

  return bundles;
}

export async function filesFromDrop(data: DataTransfer): Promise<File[]> {
  const entries = Array.from(data.items ?? [])
    .map((item) => item.webkitGetAsEntry?.() ?? null)
    .filter((entry): entry is FileSystemEntry => Boolean(entry));
  if (entries.length > 0) {
    const files: File[] = [];
    for (const entry of entries) await walkEntry(entry, files);
    if (files.length > 0) return files;
  }
  return Array.from(data.files ?? []);
}

async function walkEntry(entry: FileSystemEntry, out: File[]) {
  if (out.length >= MAX_DROP_FILES) {
    throw new UserError("That drop has more than 800 model files. Drop one scan folder at a time.");
  }
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => {
      (entry as FileSystemFileEntry).file(resolve, reject);
    });
    if (!KEEP_EXT.has(extensionOf(file))) return;
    setPath(file, entry.fullPath.replace(/^\/+/, ""));
    out.push(file);
    if (out.length > MAX_DROP_FILES) {
      throw new UserError("That drop has more than 800 model files. Drop one scan folder at a time.");
    }
    return;
  }
  if (!entry.isDirectory) return;
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  const children: FileSystemEntry[] = [];
  let batch: FileSystemEntry[] = [];
  do {
    batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    children.push(...batch);
  } while (batch.length > 0);
  for (const child of children) await walkEntry(child, out);
}
