import { Group, Object3D, Vector3 } from "three";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { UserError } from "@/composer/format";
import { fitPointSize } from "@/composer/materials";
import type { Mode, PreparedModel, ProgressUpdate } from "@/composer/types";

export type SceneInfo = {
  savedAt: number;
  count: number;
  name: string;
  mode: Mode;
};

export type ScenePiece = {
  name: string;
  folder: string;
  fileNames: string[];
  visible: boolean;
  locked: boolean;
  warnings: string[];
  swatch: string;
  triangles: number;
  bytes: number;
  importPosition: [number, number, number];
  object: Object3D;
};

type StoredModel = Omit<ScenePiece, "object"> & { glb: ArrayBuffer };

type StoredScene = {
  info: SceneInfo;
  models: StoredModel[];
};

const DB_NAME = "kiln";
const DB_VERSION = 1;

function nextFrame() {
  return new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta");
      if (!db.objectStoreNames.contains("scene")) db.createObjectStore("scene");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Could not open scene storage."));
  });
}

function idbRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Scene storage failed."));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("Scene storage failed."));
    tx.onabort = () => reject(tx.error ?? new Error("Scene storage was aborted."));
  });
}

function storageError(err: unknown): UserError {
  const name = err && typeof err === "object" && "name" in err ? String((err as { name: unknown }).name) : "";
  if (name === "QuotaExceededError") {
    return new UserError("This browser ran out of space for the saved scene. Free some site storage and try again.");
  }
  return err instanceof UserError ? err : new UserError("The scene could not be saved in this browser.");
}

async function objectToGlb(object: Object3D): Promise<ArrayBuffer> {
  const clone = object.clone(true);
  clone.visible = true;
  clone.traverse((child) => {
    child.visible = true;
  });
  const exporter = new GLTFExporter();
  const result = await exporter.parseAsync(clone, { binary: true, onlyVisible: true, trs: true });
  if (!(result instanceof ArrayBuffer)) throw new UserError(`Could not store ${object.name || "a model"}.`);
  return result;
}

async function glbToObject(buffer: ArrayBuffer): Promise<Object3D> {
  if (!isGlb(buffer)) throw new UserError("The saved scene is damaged. Discard it and save again.");
  const loader = new GLTFLoader();
  const gltf = await loader.parseAsync(buffer.slice(0), "");
  const child = gltf.scene.children[0];
  return child ?? gltf.scene;
}

function isGlb(buffer: ArrayBuffer) {
  if (buffer.byteLength < 20) return false;
  const view = new DataView(buffer);
  return view.getUint32(0, true) === 0x46546c67 && view.getUint32(4, true) === 2;
}

function asModelRoot(object: Object3D): Group {
  if ((object as Group).isGroup) return object as Group;
  const group = new Group();
  group.name = object.name;
  group.position.copy(object.position);
  group.quaternion.copy(object.quaternion);
  group.scale.copy(object.scale);
  object.position.set(0, 0, 0);
  object.quaternion.identity();
  object.scale.set(1, 1, 1);
  while (object.children.length > 0) {
    const child = object.children[0];
    if (child) group.add(child);
  }
  return group;
}

export async function sceneInfo(): Promise<SceneInfo | null> {
  if (typeof indexedDB === "undefined") return null;
  try {
    const db = await openDb();
    try {
      const tx = db.transaction("meta", "readonly");
      const info = await idbRequest<SceneInfo | undefined>(tx.objectStore("meta").get("latest"));
      await txDone(tx);
      if (!info?.savedAt || !(info.count > 0)) return null;
      return info;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

export async function saveScene(
  pieces: ScenePiece[],
  meta: { name: string; mode: Mode },
  onProgress: (progress: ProgressUpdate) => void,
): Promise<SceneInfo> {
  if (pieces.length === 0) throw new UserError("Load a model before saving the scene.");
  const models: StoredModel[] = [];
  for (let index = 0; index < pieces.length; index += 1) {
    const piece = pieces[index];
    if (!piece) continue;
    onProgress({
      title: "Saving scene…",
      detail: `${piece.name} · ${index + 1} of ${pieces.length}`,
      progress: index / Math.max(pieces.length, 1),
    });
    await nextFrame();
    let glb: ArrayBuffer;
    try {
      glb = await objectToGlb(piece.object);
    } catch (err) {
      throw storageError(err);
    }
    models.push({
      name: piece.name,
      folder: piece.folder,
      fileNames: piece.fileNames,
      visible: piece.visible,
      locked: piece.locked,
      warnings: piece.warnings,
      swatch: piece.swatch,
      triangles: piece.triangles,
      bytes: piece.bytes,
      importPosition: piece.importPosition,
      glb,
    });
  }
  const info: SceneInfo = {
    savedAt: Date.now(),
    count: models.length,
    name: meta.name || "kiln-scene",
    mode: meta.mode,
  };
  onProgress({ title: "Writing scene…", detail: "Stored in this browser.", progress: 0.96 });
  await nextFrame();
  try {
    const db = await openDb();
    try {
      const tx = db.transaction(["meta", "scene"], "readwrite");
      tx.objectStore("meta").put(info, "latest");
      tx.objectStore("scene").put({ info, models } satisfies StoredScene, "latest");
      await txDone(tx);
    } finally {
      db.close();
    }
  } catch (err) {
    throw storageError(err);
  }
  return info;
}

export async function readScene(
  onProgress: (progress: ProgressUpdate) => void,
): Promise<{ info: SceneInfo; models: Array<PreparedModel & { visible: boolean; locked: boolean }> }> {
  if (typeof indexedDB === "undefined") throw new UserError("This browser cannot store a scene.");
  onProgress({ title: "Reading saved scene…", progress: 0.08 });
  await nextFrame();
  const db = await openDb();
  let stored: StoredScene | undefined;
  try {
    const tx = db.transaction("scene", "readonly");
    stored = await idbRequest<StoredScene | undefined>(tx.objectStore("scene").get("latest"));
    await txDone(tx);
  } finally {
    db.close();
  }
  if (!stored?.models?.length) throw new UserError("No saved scene was found.");
  const models: Array<PreparedModel & { visible: boolean; locked: boolean }> = [];
  for (let index = 0; index < stored.models.length; index += 1) {
    const item = stored.models[index];
    if (!item) continue;
    onProgress({
      title: "Restoring scene…",
      detail: `${item.name} · ${index + 1} of ${stored.models.length}`,
      progress: 0.15 + (index / stored.models.length) * 0.8,
    });
    await nextFrame();
    const object = asModelRoot(await glbToObject(item.glb));
    fitPointSize(object);
    object.name = item.name;
    const position = item.importPosition;
    models.push({
      name: item.name,
      folder: item.folder,
      fileNames: item.fileNames,
      object,
      triangles: item.triangles,
      bytes: item.bytes,
      warnings: item.warnings,
      swatch: item.swatch,
      importPosition: new Vector3(position[0], position[1], position[2]),
      visible: item.visible,
      locked: item.locked,
    });
  }
  return { info: stored.info, models };
}

export async function clearScene(): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const db = await openDb();
  try {
    const tx = db.transaction(["meta", "scene"], "readwrite");
    tx.objectStore("meta").delete("latest");
    tx.objectStore("scene").delete("latest");
    await txDone(tx);
  } finally {
    db.close();
  }
}
