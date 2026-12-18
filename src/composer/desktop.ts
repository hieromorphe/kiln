import { setPath } from "@/composer/files";

export type DesktopPick = {
  name: string;
  relativePath: string;
  url: string;
};

export type KilnBridge = {
  desktop: true;
  /** Packaged phone app. Same raised file caps as desktop. It still cannot run the Windows on-disk decimator. */
  phone?: true;
  openFolder?: () => Promise<DesktopPick[] | null>;
  openFiles?: () => Promise<DesktopPick[] | null>;
  pathForFile?: (file: File) => string;
  openDropped?: (paths: string[]) => Promise<DesktopPick[] | null>;
  saveBytes?: (filename: string, bytes: Uint8Array) => Promise<string | null>;
  saveBeside?: (directory: string, filename: string, bytes: Uint8Array) => Promise<string | null>;
  decimateArchive?: () => Promise<{ done: true; note: string; triangles: number; bytes: number } | null>;
  onDecimateProgress?: (callback: (progress: { title?: string; detail?: string; progress?: number }) => void) => () => void;
};

declare global {
  interface Window {
    kiln?: KilnBridge;
  }
}

export function isDesktopApp() {
  return typeof window !== "undefined" && window.kiln?.desktop === true && window.kiln.phone !== true;
}

export async function filesFromPicks(chosen: DesktopPick[]): Promise<File[]> {
  const files: File[] = [];
  for (const item of chosen) {
    const response = await fetch(item.url);
    if (!response.ok) throw new Error(`Could not read ${item.name}.`);
    const blob = await response.blob();
    const file = new File([blob], item.name, { type: blob.type || "application/octet-stream" });
    setPath(file, item.relativePath);
    files.push(file);
  }
  return files;
}

export async function desktopFiles(kind: "folder" | "files", beforeRead?: () => void): Promise<File[] | null> {
  const bridge = window.kiln;
  const pick = kind === "folder" ? bridge?.openFolder : bridge?.openFiles;
  if (!pick) return null;
  const chosen = await pick();
  if (!chosen) return null;
  beforeRead?.();
  return filesFromPicks(chosen);
}
