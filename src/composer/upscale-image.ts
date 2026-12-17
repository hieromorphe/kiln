import type { ProgressUpdate } from "@/composer/types";

export const MAX_EDGE = 4096;
export const DESKTOP_MAX_EDGE = 8192;

export type Scale = 2 | 4;
export type Quality = "fast" | "high";

export type UpscalePlan =
  | { kind: "confirm"; message: string }
  | { kind: "sharpen" }
  | { kind: "ai"; scale: Scale; fitEdge: number; limited: boolean };

export type EnhanceOptions = {
  scale: Scale;
  quality: Quality;
  force: boolean;
  maxEdge?: number;
  signal: AbortSignal;
  onProgress: (update: ProgressUpdate) => void;
};

export type EnhanceResult =
  | { status: "ok"; message: string; width: number; height: number; fallback: boolean; limited: boolean }
  | { status: "confirm"; message: string }
  | { status: "empty"; message: string }
  | { status: "cancelled" }
  | { status: "error"; message: string };

export function planUpscale(width: number, height: number, scale: Scale, force: boolean, maxEdge = MAX_EDGE): UpscalePlan {
  const long = Math.max(width, height);
  const cap = maxEdge > 0 ? maxEdge : MAX_EDGE;
  if (long >= cap) {
    if (!force) {
      return {
        kind: "confirm",
        message: `This texture is already ${width}×${height}. Going past ${cap}px can run out of memory. Sharpen it in place, or skip.`,
      };
    }
    return { kind: "sharpen" };
  }
  if (long * scale <= cap) return { kind: "ai", scale, fitEdge: long * scale, limited: false };
  if (scale === 4 && long * 2 <= cap) return { kind: "ai", scale: 2, fitEdge: long * 2, limited: true };
  return { kind: "ai", scale: 2, fitEdge: cap, limited: true };
}

export function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

export function abortError(): Error {
  const error = new Error("Upscale cancelled");
  error.name = "AbortError";
  return error;
}

export function isStartup(error: unknown): boolean {
  return error instanceof Error && error.name === "StartupError";
}

/** Where the bundled ESRGAN weights live, for a site or a packaged desktop window. */
export function modelFileUrl(
  page: { origin: string; href: string },
  base: string,
  quality: Quality,
  scale: Scale,
): string {
  const folder = quality === "high" ? "medium" : "slim";
  const name = `models/${folder}-${scale}x/model.json`;
  const origin = page.origin || "";
  if (!origin || origin === "null" || origin === "file://") return `kiln-app://local/${name}`;
  if (origin.startsWith("kiln-app:")) return `${origin}/${name}`;
  if (origin.startsWith("http:") || origin.startsWith("https:")) return `${origin}/${name}`;
  const href = page.href.replace(/\/assets\/[^/?#]*$/, "/index.html");
  return new URL(name, new URL(base || "./", href)).href;
}

export function startupError(message: string): Error {
  const error = new Error(message);
  error.name = "StartupError";
  return error;
}

/** 3×3 box blur, then add back the high-frequency residual. */
export function unsharpRGBA(src: Uint8ClampedArray, width: number, height: number, amount = 0.9): Uint8ClampedArray {
  const blur = boxBlur(src, width, height);
  const out = new Uint8ClampedArray(src.length);
  for (let i = 0; i < src.length; i += 4) {
    for (let channel = 0; channel < 3; channel += 1) {
      const sample = src[i + channel] ?? 0;
      const soft = blur[i + channel] ?? sample;
      const value = Math.round(sample + amount * (sample - soft));
      out[i + channel] = value < 0 ? 0 : value > 255 ? 255 : value;
    }
    out[i + 3] = src[i + 3] ?? 255;
  }
  return out;
}

function boxBlur(src: Uint8ClampedArray, width: number, height: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(src.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let red = 0;
      let green = 0;
      let blue = 0;
      let count = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        const yy = y + dy;
        if (yy < 0 || yy >= height) continue;
        for (let dx = -1; dx <= 1; dx += 1) {
          const xx = x + dx;
          if (xx < 0 || xx >= width) continue;
          const index = (yy * width + xx) * 4;
          red += src[index] ?? 0;
          green += src[index + 1] ?? 0;
          blue += src[index + 2] ?? 0;
          count += 1;
        }
      }
      const index = (y * width + x) * 4;
      out[index] = red / count;
      out[index + 1] = green / count;
      out[index + 2] = blue / count;
      out[index + 3] = src[index + 3] ?? 255;
    }
  }
  return out;
}
