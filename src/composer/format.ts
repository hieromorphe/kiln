export class UserError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UserError";
  }
}

export function errorText(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === "string" && err) return err;
  if (err && typeof err === "object" && "message" in err) {
    const message = (err as { message?: unknown }).message;
    if (typeof message === "string" && message) return message;
  }
  return "Something went wrong. Try a smaller texture size, or reload if the view goes blank.";
}

export function isHeavyError(err: unknown): boolean {
  const text = errorText(err).toLowerCase();
  return (
    err instanceof RangeError ||
    text.includes("memory") ||
    text.includes("allocation") ||
    text.includes("out of") ||
    text.includes("arraybuffer") ||
    text.includes("too large") ||
    text.includes("invalid typed array") ||
    text.includes("context lost")
  );
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  const digits = value >= 10 || index === 0 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[index]}`;
}

export function formatCount(value: number): string {
  if (!Number.isFinite(value)) return "0";
  if (value >= 1_000_000) {
    const digits = value >= 10_000_000 ? 0 : 2;
    return `${(value / 1_000_000).toFixed(digits)}M`;
  }
  if (value >= 1_000) {
    const digits = value >= 100_000 ? 0 : 1;
    return `${(value / 1_000).toFixed(digits)}k`;
  }
  return String(Math.round(value));
}

export function safeName(name: string): string {
  const cleaned = name
    .trim()
    .replace(/[^\w.\-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned || "model";
}

export function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export const TRI_WARN = 1_500_000;
export const TRI_HEAVY = 5_000_000;
export const BAKE_LIMIT = 750_000;
export const OFFSET_WARN = 5_000;
export const MAX_OBJ_BYTES = 420 * 1024 * 1024;
export const WARN_OBJ_BYTES = 100 * 1024 * 1024;
/** S23 Ultra, 8 or 12 GB, app process rather than a browser tab. */
export const PHONE_OBJ_BYTES = 1024 * 1024 * 1024;
export const PHONE_WARN_BYTES = 400 * 1024 * 1024;
export const PHONE_VERTS = 24_000_000;

/** Browser tabs stay on the smaller caps. The phone raises them. The Windows app raises them further. */
let diskDecimate = false;

/** The on-disk Windows decimator is a separate process, so it can hold a full archive. */
export function enableDiskDecimate() {
  diskDecimate = true;
}

export function hostLimits() {
  if (diskDecimate) {
    return { maxObj: 8 * 1024 * 1024 * 1024, warnObj: 8 * 1024 * 1024 * 1024, maxVerts: 80_000_000 };
  }
  const kiln = typeof window !== "undefined" ? window.kiln : undefined;
  if (kiln?.phone) {
    if ((kiln.ramGb ?? 0) >= 10) {
      return { maxObj: 2 * 1024 * 1024 * 1024, warnObj: 800 * 1024 * 1024, maxVerts: 48_000_000 };
    }
    return { maxObj: PHONE_OBJ_BYTES, warnObj: PHONE_WARN_BYTES, maxVerts: PHONE_VERTS };
  }
  if (!kiln?.desktop) {
    return { maxObj: MAX_OBJ_BYTES, warnObj: WARN_OBJ_BYTES, maxVerts: 18_000_000 };
  }
  return {
    maxObj: 2 * 1024 * 1024 * 1024,
    warnObj: 800 * 1024 * 1024,
    maxVerts: 48_000_000,
  };
}
