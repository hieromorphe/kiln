import type { DecimateChoice, Mode, TextureChoice, TransformMode } from "@/composer/types";

export type Prefs = {
  mode: Mode;
  grid: boolean;
  axes: boolean;
  snapMove: boolean;
  snapMoveStep: number;
  snapRotate: boolean;
  snapRotateStep: number;
  autoGround: boolean;
  autoCenter: boolean;
  lowMemory: boolean;
  decimate: DecimateChoice;
  doubleSide: boolean;
  dpr: number;
  maxTexture: TextureChoice;
  optimize: boolean;
  format: "glb" | "gltf";
  screenshot: boolean;
};

const KEY = "kiln.prefs.v1";

export const defaultPrefs: Prefs = {
  mode: "composer",
  grid: true,
  axes: true,
  snapMove: false,
  snapMoveStep: 0.1,
  snapRotate: false,
  snapRotateStep: 15,
  autoGround: false,
  autoCenter: false,
  lowMemory: false,
  decimate: "auto",
  doubleSide: true,
  dpr: 1.5,
  maxTexture: 2048,
  optimize: false,
  format: "glb",
  screenshot: true,
};

function isMode(value: unknown): value is Mode {
  return value === "composer" || value === "exporter";
}

function isDecimate(value: unknown): value is Prefs["decimate"] {
  return value === "off" || value === "auto" || value === "500000" || value === "1000000" || value === "2000000";
}

export function loadPrefs(): Prefs {
  if (typeof localStorage === "undefined") return { ...defaultPrefs };
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...defaultPrefs };
    const parsed = JSON.parse(raw) as Partial<Prefs>;
    const maxTexture = parsed.maxTexture;
    const texture: TextureChoice =
      maxTexture === null || maxTexture === 1024 || maxTexture === 2048 || maxTexture === 4096 || maxTexture === 8192
        ? maxTexture
        : defaultPrefs.maxTexture;
    return {
      ...defaultPrefs,
      ...parsed,
      mode: isMode(parsed.mode) ? parsed.mode : defaultPrefs.mode,
      maxTexture: texture,
      format: parsed.format === "gltf" ? "gltf" : "glb",
      screenshot: typeof parsed.screenshot === "boolean" ? parsed.screenshot : defaultPrefs.screenshot,
      dpr: parsed.dpr === 1 || parsed.dpr === 2 ? parsed.dpr : defaultPrefs.dpr,
      decimate: isDecimate(parsed.decimate) ? parsed.decimate : defaultPrefs.decimate,
    };
  } catch {
    return { ...defaultPrefs };
  }
}

export function savePrefs(prefs: Prefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // Private mode can reject storage; the session still works.
  }
}

export function placeMode(prefs: Prefs): "keep" | "center" | "ground" {
  if (prefs.autoGround) return "ground";
  if (prefs.autoCenter) return "center";
  return "keep";
}

export type { TransformMode };
