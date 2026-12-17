import type { Group, Vector3 } from "three";

export type Mode = "composer" | "exporter";
export type TransformMode = "translate" | "rotate" | "scale";
export type TextureChoice = 1024 | 2048 | 4096 | 8192 | null;
export type PlaceMode = "keep" | "center" | "ground";

export type ProgressUpdate = {
  title: string;
  detail?: string;
  progress: number | null;
};

export type TRS = {
  position: [number, number, number];
  rotation: [number, number, number];
  scale: [number, number, number];
};

export type ModelMeta = {
  id: string;
  name: string;
  folder: string;
  fileNames: string[];
  visible: boolean;
  locked: boolean;
  triangles: number;
  points: number;
  bytes: number;
  warnings: string[];
  swatch: string;
  far: boolean;
};

export type Snapshot = {
  mode: Mode;
  models: ModelMeta[];
  selectedId: string | null;
  trs: TRS | null;
  triangles: number;
  points: number;
  memoryBytes: number;
  geometries: number;
  textures: number;
  contextLost: boolean;
  unsupported: boolean;
  transformMode: TransformMode;
};

export type PreparedModel = {
  name: string;
  folder: string;
  fileNames: string[];
  object: Group;
  triangles: number;
  bytes: number;
  warnings: string[];
  swatch: string;
  importPosition: Vector3;
};

export type DecimateChoice = "off" | "auto" | "500000" | "1000000" | "2000000";

export type LoadOptions = {
  lowMemory: boolean;
  doubleSide: boolean;
  place: PlaceMode;
  groupAsOne: boolean;
  decimate: DecimateChoice;
};
