import { abortError, isAbort, modelFileUrl, startupError, type Quality, type Scale } from "@/composer/upscale-image";
import type { KilnUpscaleModel } from "@/composer/upscale-models";

export type PixelBuffer = { width: number; height: number; rgba: Uint8ClampedArray };

type TfModule = typeof import("@tensorflow/tfjs");

let tfPromise: Promise<TfModule> | null = null;
const upscalers = new Map<string, Promise<InstanceType<typeof import("upscaler").default>>>();

async function tensorflow(): Promise<TfModule> {
  if (!tfPromise) {
    tfPromise = (async () => {
      try {
        const tf = await import("@tensorflow/tfjs");
        await tf.ready();
        if (tf.getBackend() !== "webgl") {
          try {
            await tf.setBackend("webgl");
            await tf.ready();
          } catch {
            await tf.setBackend("cpu");
            await tf.ready();
          }
        }
        return tf;
      } catch (err) {
        tfPromise = null;
        throw startupError(err instanceof Error ? err.message : "Could not start TensorFlow.js");
      }
    })();
  }
  return tfPromise;
}

async function modelDefinition(quality: Quality, scale: Scale): Promise<KilnUpscaleModel> {
  const mod =
    quality === "high"
      ? scale === 4
        ? await import("@upscalerjs/esrgan-medium/4x")
        : await import("@upscalerjs/esrgan-medium/2x")
      : scale === 4
        ? await import("@upscalerjs/esrgan-slim/4x")
        : await import("@upscalerjs/esrgan-slim/2x");
  return mod.default;
}

async function modelPath(tf: TfModule, quality: Quality, scale: Scale): Promise<{ path: string; idb: string }> {
  const idb = `indexeddb://kiln-esrgan-${quality}-${scale}`;
  const http = modelFileUrl(location, import.meta.env.BASE_URL || "/", quality, scale);
  try {
    const listed = await tf.io.listModels();
    if (listed[idb]) return { path: idb, idb };
  } catch {
    // IndexedDB can be blocked. The same-origin model files still load.
  }
  return { path: http, idb };
}

async function upscalerFor(quality: Quality, scale: Scale, onProgress: (amount: number, detail: string) => void) {
  const key = `${quality}:${scale}`;
  const cached = upscalers.get(key);
  if (cached) return cached;
  const pending = (async () => {
    onProgress(0.04, "Loading the AI model…");
    const tf = await tensorflow();
    const [Upscaler, definition, located] = await Promise.all([
      import("upscaler").then((mod) => mod.default),
      modelDefinition(quality, scale),
      modelPath(tf, quality, scale),
    ]);
    const upscaler = new Upscaler({ model: { ...definition, path: located.path } });
    try {
      await upscaler.ready;
    } catch (err) {
      if (!located.path.startsWith("indexeddb:")) {
        throw startupError(err instanceof Error ? err.message : "Could not load the upscaling model");
      }
      const localPath = modelFileUrl(location, import.meta.env.BASE_URL || "/", quality, scale);
      const local = new Upscaler({ model: { ...definition, path: localPath } });
      try {
        await local.ready;
      } catch (localErr) {
        throw startupError(localErr instanceof Error ? localErr.message : "Could not load the upscaling model");
      }
      return local;
    }
    if (!located.path.startsWith("indexeddb:")) {
      try {
        const loaded = await upscaler.getModel();
        await loaded.model.save(located.idb);
      } catch {
        // The weights still live in the HTTP cache for this visit.
      }
    }
    return upscaler;
  })();
  upscalers.set(key, pending);
  try {
    return await pending;
  } catch (err) {
    upscalers.delete(key);
    throw err;
  }
}

export async function upscaleBitmap(
  bitmap: ImageBitmap,
  options: {
    scale: Scale;
    quality: Quality;
    signal: AbortSignal;
    onProgress: (amount: number, detail: string) => void;
  },
): Promise<PixelBuffer> {
  if (options.signal.aborted) throw abortError();
  const upscaler = await upscalerFor(options.quality, options.scale, options.onProgress);
  if (options.signal.aborted) throw abortError();
  const patch = Math.max(32, Math.min(128, bitmap.width, bitmap.height));
  const padding = Math.min(8, Math.floor(patch / 4));
  let tensor: Awaited<ReturnType<typeof upscaler.upscale>> | null = null;
  try {
    tensor = await upscaler.upscale(bitmap, {
      output: "tensor",
      patchSize: patch,
      padding,
      awaitNextFrame: true,
      signal: options.signal,
      progress: (amount: number) => {
        const percent = Math.max(0, Math.min(1, amount));
        options.onProgress(percent, `Upscaling… ${Math.round(percent * 100)}%`);
      },
    });
  } catch (err) {
    if (options.signal.aborted || isAbort(err)) throw abortError();
    throw err;
  }
  const values = await tensor.data();
  const height = tensor.shape[0] ?? bitmap.height * options.scale;
  const width = tensor.shape[1] ?? bitmap.width * options.scale;
  tensor.dispose();
  const rgba = new Uint8ClampedArray(width * height * 4);
  const channels = values.length / (width * height) >= 4 ? 4 : 3;
  let peak = 0;
  const sampleStep = Math.max(1, Math.floor((width * height) / 4000));
  for (let i = 0; i < width * height; i += sampleStep) peak = Math.max(peak, values[i * channels] ?? 0);
  const gain = peak > 0 && peak <= 1.5 ? 255 : 1;
  for (let i = 0; i < width * height; i += 1) {
    const source = i * channels;
    const target = i * 4;
    rgba[target] = clampByte((values[source] ?? 0) * gain);
    rgba[target + 1] = clampByte((values[source + 1] ?? 0) * gain);
    rgba[target + 2] = clampByte((values[source + 2] ?? 0) * gain);
    rgba[target + 3] = channels === 4 ? clampByte((values[source + 3] ?? 1) * gain) : 255;
  }
  return { width, height, rgba };
}

function clampByte(value: number): number {
  const rounded = Math.round(value);
  return rounded < 0 ? 0 : rounded > 255 ? 255 : rounded;
}
