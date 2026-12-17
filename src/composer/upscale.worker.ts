import { isAbort, isStartup } from "@/composer/upscale-image";
import { upscaleBitmap, type PixelBuffer } from "@/composer/upscale-ai";
import type { Quality, Scale } from "@/composer/upscale-image";

type InMessage =
  | { type: "upscale"; id: number; bitmap: ImageBitmap; scale: Scale; quality: Quality }
  | { type: "cancel"; id: number };

type OutMessage =
  | { type: "progress"; id: number; progress: number; detail: string }
  | { type: "done"; id: number; width: number; height: number; buffer: ArrayBuffer }
  | { type: "cancelled"; id: number }
  | { type: "error"; id: number; startup: boolean; message: string };

const scope: {
  onmessage: ((event: MessageEvent<InMessage>) => void) | null;
  postMessage: (message: OutMessage, transfer?: Transferable[]) => void;
} = self as unknown as {
  onmessage: ((event: MessageEvent<InMessage>) => void) | null;
  postMessage: (message: OutMessage, transfer?: Transferable[]) => void;
};
let current: AbortController | null = null;
let currentId = 0;

scope.onmessage = (event: MessageEvent<InMessage>) => {
  const message = event.data;
  if (!message || typeof message !== "object") return;
  if (message.type === "cancel") {
    if (message.id === currentId) current?.abort();
    return;
  }
  if (message.type !== "upscale") return;
  if (typeof message.id !== "number" || !(message.bitmap instanceof ImageBitmap)) return;
  if ((message.scale !== 2 && message.scale !== 4) || (message.quality !== "fast" && message.quality !== "high")) {
    message.bitmap.close();
    return;
  }
  current?.abort();
  const abort = new AbortController();
  current = abort;
  currentId = message.id;
  const { id, bitmap, scale, quality } = message;
  void run(id, bitmap, scale, quality, abort.signal);
};

async function run(id: number, bitmap: ImageBitmap, scale: Scale, quality: Quality, signal: AbortSignal) {
  try {
    const pixels = await upscaleBitmap(bitmap, {
      scale,
      quality,
      signal,
      onProgress: (progress, detail) => {
        const update: OutMessage = { type: "progress", id, progress, detail };
        scope.postMessage(update);
      },
    });
    bitmap.close();
    postPixels(id, pixels);
  } catch (err) {
    bitmap.close();
    if (signal.aborted || isAbort(err)) {
      const update: OutMessage = { type: "cancelled", id };
      scope.postMessage(update);
      return;
    }
    const update: OutMessage = {
      type: "error",
      id,
      startup: isStartup(err),
      message: err instanceof Error ? err.message : "Upscale failed",
    };
    scope.postMessage(update);
  }
}

function postPixels(id: number, pixels: PixelBuffer) {
  const copy = new Uint8ClampedArray(pixels.rgba);
  const buffer = copy.buffer as ArrayBuffer;
  const update: OutMessage = { type: "done", id, width: pixels.width, height: pixels.height, buffer };
  scope.postMessage(update, [buffer]);
}
