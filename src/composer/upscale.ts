import { CanvasTexture, type Object3D, type Texture } from "three";
import { isMesh, isSharedTexture, materialsOf } from "@/composer/materials";
import {
  MAX_EDGE,
  abortError,
  isAbort,
  isStartup,
  planUpscale,
  unsharpRGBA,
  type EnhanceOptions,
  type EnhanceResult,
  type Quality,
  type Scale,
} from "@/composer/upscale-image";
import type { MeshStandardMaterial } from "three";
import type { PixelBuffer } from "@/composer/upscale-ai";

type WorkerResult = "startup" | "fail" | { pixels: PixelBuffer };

export async function enhanceModelTextures(
  root: Object3D,
  sceneRoots: Object3D[],
  options: EnhanceOptions,
): Promise<EnhanceResult> {
  const maps = photoMaps(root);
  if (maps.length === 0) {
    return {
      status: "empty",
      message: "This model has no photo texture to enhance. Load an OBJ, GLB, or glTF that includes an albedo map.",
    };
  }

  const sources: { texture: Texture; canvas: HTMLCanvasElement }[] = [];
  for (const texture of maps) {
    const canvas = drawTexture(texture);
    if (canvas) sources.push({ texture, canvas });
  }
  if (sources.length === 0) {
    return { status: "error", message: "Kiln can’t read this model’s texture. Try a PNG or JPEG albedo." };
  }

  const cap = options.maxEdge && options.maxEdge > 0 ? options.maxEdge : MAX_EDGE;
  for (const source of sources) {
    const plan = planUpscale(source.canvas.width, source.canvas.height, options.scale, options.force, cap);
    if (plan.kind === "confirm") return { status: "confirm", message: plan.message };
  }

  const ai = sharedAi;
  let count = 0;
  let width = 0;
  let height = 0;
  let fallback = false;
  let limited = false;
  let used: Scale | 1 = options.scale;

  try {
    for (let index = 0; index < sources.length; index += 1) {
      if (options.signal.aborted) return { status: "cancelled" };
      const source = sources[index]!;
      const plan = planUpscale(source.canvas.width, source.canvas.height, options.scale, true, cap);
      const scale: Scale | 1 = plan.kind === "ai" ? plan.scale : 1;
      const fitEdge = plan.kind === "ai" ? plan.fitEdge : Math.max(source.canvas.width, source.canvas.height);
      if (plan.kind === "ai" && plan.limited) limited = true;
      if (scale === 1) fallback = true;
      used = scale;

      const report = (local: number, detail: string) => {
        const span = 0.9 / sources.length;
        options.onProgress({
          title: "Enhancing texture",
          detail: sources.length > 1 ? `Texture ${index + 1} of ${sources.length}. ${detail}` : detail,
          progress: 0.04 + (index + Math.max(0, Math.min(1, local))) * span,
        });
      };

      const opaque = opaqueCanvas(source.canvas);
      const alpha = extractAlpha(source.canvas);
      let next = opaque;
      let usedAi = false;
      if (scale !== 1) {
        const aiPixels = await ai.upscale(opaque, scale, options.quality, options.signal, report);
        if (options.signal.aborted) return { status: "cancelled" };
        if (aiPixels) {
          next = pixelsToCanvas(aiPixels);
          usedAi = true;
        }
      }
      if (!usedAi) {
        fallback = true;
        report(0.2, scale === 1 ? "Sharpening…" : "Sharpening the texture…");
        next = await sharpenCanvas(opaque, scale === 1 ? 1 : scale, options.signal, (local) => report(0.2 + local * 0.7, "Sharpening…"));
      }
      if (options.signal.aborted) return { status: "cancelled" };
      next = fitLongEdge(next, Math.min(cap, fitEdge));
      if (alpha) applyAlpha(next, alpha, source.canvas.width, source.canvas.height);
      const texture = cloneTexture(source.texture, next);
      retarget(root, source.texture, texture);
      releaseTexture(sceneRoots, source.texture);
      count += 1;
      if (next.width * next.height >= width * height) {
        width = next.width;
        height = next.height;
      }
    }
  } catch (err) {
    if (options.signal.aborted || isAbort(err)) return { status: "cancelled" };
    return { status: "error", message: err instanceof Error ? err.message : "Could not enhance that texture." };
  }

  if (count === 0) return { status: "error", message: "Could not enhance that texture." };
  return {
    status: "ok",
    width,
    height,
    fallback,
    limited,
    message: describe(count, width, height, fallback, limited, options.scale, used, cap),
  };
}

function describe(
  count: number,
  width: number,
  height: number,
  fallback: boolean,
  limited: boolean,
  requested: Scale,
  used: Scale | 1,
  cap: number,
): string {
  const size = `${width}×${height}`;
  if (used === 1) {
    return count > 1
      ? `Sharpened ${count} textures in place. Largest is ${size}.`
      : `Texture is already ${size}. Kiln sharpened it in place instead of upscaling past ${cap}px.`;
  }
  if (fallback && limited && requested !== used) {
    return `${requested}× would pass ${cap}px, and the AI model didn’t run, so Kiln sharpened the texture to ${size}.`;
  }
  if (fallback) {
    return count > 1
      ? `The AI model couldn’t run, so Kiln sharpened ${count} textures. Largest is ${size}.`
      : `The AI model couldn’t run in this browser, so Kiln sharpened the texture to ${size}.`;
  }
  if (limited && requested !== used) return `${requested}× would pass ${cap}px, so Kiln used ${used}×. Texture is now ${size}.`;
  if (limited) return `Texture upscaled and fit to ${size} so the long edge stays within ${cap}px.`;
  return count > 1 ? `Upscaled ${count} textures. Largest is ${size}.` : `Texture upscaled to ${size}.`;
}

class AiClient {
  private worker: Worker | null = null;
  private job = 0;
  private aiDown = false;

  async upscale(
    canvas: HTMLCanvasElement,
    scale: Scale,
    quality: Quality,
    signal: AbortSignal,
    onProgress: (amount: number, detail: string) => void,
  ): Promise<PixelBuffer | null> {
    if (this.aiDown || signal.aborted) return null;
    const fromWorker = await this.tryWorker(canvas, scale, quality, signal, onProgress);
    if (fromWorker && typeof fromWorker === "object") return fromWorker.pixels;
    if (fromWorker === "fail") return null;
    try {
      const bitmap = await createImageBitmap(canvas);
      const { upscaleBitmap } = await import("@/composer/upscale-ai");
      const pixels = await upscaleBitmap(bitmap, { scale, quality, signal, onProgress });
      bitmap.close();
      return pixels;
    } catch (err) {
      if (signal.aborted || isAbort(err)) throw abortError();
      if (isStartup(err)) this.aiDown = true;
      return null;
    }
  }

  stop() {
    this.worker?.terminate();
    this.worker = null;
  }

  private async tryWorker(
    canvas: HTMLCanvasElement,
    scale: Scale,
    quality: Quality,
    signal: AbortSignal,
    onProgress: (amount: number, detail: string) => void,
  ): Promise<WorkerResult> {
    let worker: Worker;
    try {
      worker = this.worker ?? new Worker(new URL("./upscale.worker.ts", import.meta.url), { type: "module" });
      this.worker = worker;
    } catch {
      return "startup";
    }
    const bitmap = await createImageBitmap(canvas);
    const id = ++this.job;
    return new Promise((resolve, reject) => {
      let heard = false;
      let settled = false;
      const finish = (value: WorkerResult, error?: Error) => {
        if (settled) return;
        settled = true;
        worker.removeEventListener("message", onMessage);
        worker.removeEventListener("error", onError);
        signal.removeEventListener("abort", onAbort);
        if (error) reject(error);
        else resolve(value);
      };
      const onAbort = () => {
        worker.postMessage({ type: "cancel", id });
        finish("fail", abortError());
      };
      const onError = () => {
        this.stop();
        finish(heard ? "fail" : "startup");
      };
      const onMessage = (event: MessageEvent) => {
        const data = event.data as {
          type?: string;
          id?: number;
          progress?: number;
          detail?: string;
          width?: number;
          height?: number;
          buffer?: ArrayBuffer;
          startup?: boolean;
        };
        if (!data || data.id !== id) return;
        if (data.type === "progress") {
          heard = true;
          onProgress(data.progress ?? 0, data.detail || "Upscaling…");
          return;
        }
        if (data.type === "done" && data.buffer && data.width && data.height) {
          finish({
            pixels: { width: data.width, height: data.height, rgba: new Uint8ClampedArray(data.buffer) },
          });
          return;
        }
        if (data.type === "cancelled") {
          finish("fail", abortError());
          return;
        }
        if (data.type === "error") {
          this.stop();
          finish(data.startup ? "startup" : "fail");
        }
      };
      signal.addEventListener("abort", onAbort, { once: true });
      worker.addEventListener("message", onMessage);
      worker.addEventListener("error", onError);
      const message = { type: "upscale" as const, id, bitmap, scale, quality };
      worker.postMessage(message, [bitmap]);
    });
  }
}

const sharedAi = new AiClient();

function photoMaps(root: Object3D): Texture[] {
  const maps: Texture[] = [];
  const seen = new Set<string>();
  root.traverse((obj) => {
    if (!isMesh(obj)) return;
    for (const material of materialsOf(obj)) {
      const map = (material as MeshStandardMaterial).map;
      if (!map || isSharedTexture(map) || seen.has(map.uuid)) continue;
      if (!(material as MeshStandardMaterial).isMeshStandardMaterial) continue;
      seen.add(map.uuid);
      maps.push(map);
    }
  });
  return maps;
}

function drawTexture(texture: Texture): HTMLCanvasElement | null {
  const image = texture.image as (CanvasImageSource & { width?: number; height?: number }) | undefined;
  const width = image?.width ?? 0;
  const height = image?.height ?? 0;
  if (!image || width < 2 || height < 2) return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  try {
    ctx.drawImage(image, 0, 0, width, height);
  } catch {
    return null;
  }
  return canvas;
}

function opaqueCanvas(source: HTMLCanvasElement): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = source.width;
  canvas.height = source.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return source;
  ctx.drawImage(source, 0, 0);
  const frame = ctx.getImageData(0, 0, canvas.width, canvas.height);
  for (let i = 3; i < frame.data.length; i += 4) frame.data[i] = 255;
  ctx.putImageData(frame, 0, 0);
  return canvas;
}

function extractAlpha(source: HTMLCanvasElement): Uint8ClampedArray | null {
  const ctx = source.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  const frame = ctx.getImageData(0, 0, source.width, source.height);
  const alpha = new Uint8ClampedArray(source.width * source.height);
  let low = 0;
  for (let i = 0; i < alpha.length; i += 1) {
    const value = frame.data[i * 4 + 3] ?? 255;
    alpha[i] = value;
    if (value < 250) low += 1;
  }
  if (low / alpha.length < 0.005) return null;
  return alpha;
}

function pixelsToCanvas(pixels: PixelBuffer): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = pixels.width;
  canvas.height = pixels.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  const frame = new ImageData(pixels.width, pixels.height);
  frame.data.set(pixels.rgba);
  ctx.putImageData(frame, 0, 0);
  return canvas;
}

async function sharpenCanvas(
  source: HTMLCanvasElement,
  scale: 1 | Scale,
  signal: AbortSignal,
  onProgress: (amount: number) => void,
): Promise<HTMLCanvasElement> {
  let current = source;
  const steps = scale === 4 ? 2 : scale === 2 ? 1 : 0;
  for (let step = 0; step < steps; step += 1) {
    if (signal.aborted) throw abortError();
    current = scale2(current);
    onProgress((step + 1) / (steps + 1));
    await yieldFrame();
  }
  if (signal.aborted) throw abortError();
  const ctx = current.getContext("2d", { willReadFrequently: true });
  if (!ctx) return current;
  const frame = ctx.getImageData(0, 0, current.width, current.height);
  const sharp = unsharpRGBA(frame.data, current.width, current.height, 0.9);
  frame.data.set(sharp);
  ctx.putImageData(frame, 0, 0);
  onProgress(1);
  return current;
}

function scale2(source: HTMLCanvasElement): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = source.width * 2;
  canvas.height = source.height * 2;
  const ctx = canvas.getContext("2d");
  if (!ctx) return source;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function fitLongEdge(source: HTMLCanvasElement, maxEdge: number): HTMLCanvasElement {
  const long = Math.max(source.width, source.height);
  if (long <= maxEdge || maxEdge < 2) return source;
  const factor = maxEdge / long;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(source.width * factor));
  canvas.height = Math.max(1, Math.round(source.height * factor));
  const ctx = canvas.getContext("2d");
  if (!ctx) return source;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function applyAlpha(canvas: HTMLCanvasElement, alpha: Uint8ClampedArray, sourceWidth: number, sourceHeight: number) {
  const scaled = scaleAlpha(alpha, sourceWidth, sourceHeight, canvas.width, canvas.height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return;
  const frame = ctx.getImageData(0, 0, canvas.width, canvas.height);
  for (let i = 0; i < scaled.length; i += 1) frame.data[i * 4 + 3] = scaled[i] ?? 255;
  ctx.putImageData(frame, 0, 0);
}

function scaleAlpha(
  alpha: Uint8ClampedArray,
  sourceWidth: number,
  sourceHeight: number,
  width: number,
  height: number,
): Uint8ClampedArray {
  const source = document.createElement("canvas");
  source.width = sourceWidth;
  source.height = sourceHeight;
  const sourceCtx = source.getContext("2d");
  const target = new Uint8ClampedArray(width * height);
  if (!sourceCtx) return target.fill(255);
  const frame = sourceCtx.createImageData(sourceWidth, sourceHeight);
  for (let i = 0; i < alpha.length; i += 1) {
    frame.data[i * 4] = 255;
    frame.data[i * 4 + 1] = 255;
    frame.data[i * 4 + 2] = 255;
    frame.data[i * 4 + 3] = alpha[i] ?? 255;
  }
  sourceCtx.putImageData(frame, 0, 0);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return target.fill(255);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, width, height);
  const scaled = ctx.getImageData(0, 0, width, height);
  for (let i = 0; i < target.length; i += 1) target[i] = scaled.data[i * 4 + 3] ?? 255;
  return target;
}

function cloneTexture(source: Texture, canvas: HTMLCanvasElement): Texture {
  const texture = new CanvasTexture(canvas);
  texture.name = source.name ? `${source.name} enhanced` : "enhanced";
  texture.colorSpace = source.colorSpace;
  texture.wrapS = source.wrapS;
  texture.wrapT = source.wrapT;
  texture.magFilter = source.magFilter;
  texture.minFilter = source.minFilter;
  texture.flipY = source.flipY;
  texture.anisotropy = source.anisotropy;
  texture.generateMipmaps = true;
  texture.repeat.copy(source.repeat);
  texture.offset.copy(source.offset);
  texture.center.copy(source.center);
  texture.rotation = source.rotation;
  texture.needsUpdate = true;
  texture.userData.kilnEnhanced = true;
  return texture;
}

function retarget(root: Object3D, source: Texture, next: Texture) {
  const clones = new Map<MeshStandardMaterial, MeshStandardMaterial>();
  root.traverse((obj) => {
    if (!isMesh(obj)) return;
    const list = materialsOf(obj);
    let changed = false;
    const replaced = list.map((material) => {
      const standard = material as MeshStandardMaterial;
      if (!standard.isMeshStandardMaterial || standard.map !== source) return material;
      changed = true;
      let clone = clones.get(standard);
      if (!clone) {
        clone = standard.clone();
        clone.map = next;
        clone.needsUpdate = true;
        clones.set(standard, clone);
      }
      return clone;
    });
    if (changed) obj.material = replaced.length === 1 ? replaced[0]! : replaced;
  });
}

function releaseTexture(roots: Object3D[], texture: Texture) {
  if (isSharedTexture(texture)) return;
  for (const root of roots) {
    let used = false;
    root.traverse((obj) => {
      if (used || !isMesh(obj)) return;
      for (const material of materialsOf(obj)) {
        if ((material as MeshStandardMaterial).map === texture) used = true;
      }
    });
    if (used) return;
  }
  const image = texture.image as { close?: () => void } | undefined;
  texture.dispose();
  image?.close?.();
}

function yieldFrame(): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, 0);
  });
}
