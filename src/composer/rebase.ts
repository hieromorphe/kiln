import type { BufferGeometry, Group, Object3D } from "three";

/** Past this, float32 world positions fall apart and a bad box can park the camera. */
const SHIFT_AT = 2_000;
const OUTLIER_METERS = 200_000;

export type Anchor = { x: number; y: number; z: number };

type Parser = { parse: (text: string) => Group };

let sharedAnchor: Anchor | null = null;
let patchedInvalid = 0;

export function clearRebaseAnchor() {
  sharedAnchor = null;
}

/** Use the shared scene anchor when a scan sits far from the origin. */
export function resolveAnchor(samples: Anchor[], maxAbs: number): { shift: Anchor | null; notes: string[] } {
  const local = samples.length ? medianAnchor(samples) : null;
  const candidate = sharedAnchor ?? local;
  if (!candidate || !(maxAbs > SHIFT_AT)) return { shift: null, notes: [] };
  const usingShared = Boolean(sharedAnchor);
  if (!sharedAnchor && absAnchor(candidate) > SHIFT_AT) sharedAnchor = { ...candidate };
  const shift = sharedAnchor ? { ...sharedAnchor } : { ...candidate };
  return { shift, notes: repairNotes(true, usingShared, shift, 0, 0) };
}

/**
 * Scanner OBJs are often georeferenced. Those numbers are exact in the text,
 * then collapse once three.js stores them as float32 — and a single invalid
 * vertex poisons the bounding box so the camera never finds the mesh.
 * Shift every scan onto one shared anchor before that happens.
 */
export function parseShiftedObj(parser: Parser, text: string): { object: Group; notes: string[] } {
  const survey = surveyVertices(text);
  const anchor = sharedAnchor ?? survey.anchor;
  const shouldShift = Boolean(anchor && survey.maxAbs > SHIFT_AT);
  const usingShared = Boolean(shouldShift && sharedAnchor);
  patchedInvalid = 0;
  const object = shouldShift && anchor ? withPositionShift(anchor, () => parser.parse(text)) : parser.parse(text);

  let shifted = shouldShift;
  let anchorUsed = anchor;
  if (shouldShift && anchor && survey.anchor && stillAtSurvey(object, survey.anchor)) {
    shiftPositions(object, anchor);
  } else if (!shouldShift) {
    const found = measure(object);
    if (found.maxAbs > SHIFT_AT) {
      anchorUsed = sharedAnchor ?? found.median;
      shiftPositions(object, anchorUsed);
      shifted = true;
    }
  }
  if (shifted && anchorUsed && absAnchor(anchorUsed) > SHIFT_AT && !sharedAnchor) sharedAnchor = { ...anchorUsed };

  const notes = repairNotes(shifted, usingShared, anchorUsed, zeroNonFinite(object) + patchedInvalid, collapseOutliers(object));
  return { object, notes };
}

/** glTF and GLB are already float32. Pull a far scan onto the shared anchor so it still lines up and draws. */
export function stabilizeLoaded(root: Object3D): string[] {
  const found = measure(root);
  let shifted = false;
  let usingShared = false;
  let anchorUsed: Anchor | null = null;
  if (found.maxAbs > SHIFT_AT) {
    usingShared = Boolean(sharedAnchor);
    anchorUsed = sharedAnchor ?? found.median;
    shiftPositions(root, anchorUsed);
    shifted = true;
    if (absAnchor(anchorUsed) > SHIFT_AT && !sharedAnchor) sharedAnchor = { ...anchorUsed };
  }
  return repairNotes(shifted, usingShared, anchorUsed, zeroNonFinite(root), collapseOutliers(root));
}

function repairNotes(
  shifted: boolean,
  usingShared: boolean,
  anchorUsed: Anchor | null,
  invalid: number,
  collapsed: number,
): string[] {
  const notes: string[] = [];
  if (shifted && anchorUsed && absAnchor(anchorUsed) > SHIFT_AT) {
    const where = `${fmt(anchorUsed.x)}, ${fmt(anchorUsed.y)}, ${fmt(anchorUsed.z)}`;
    notes.push(
      usingShared
        ? `Shifted onto the scene anchor (around ${where}) so this scan lines up with the others and stays sharp.`
        : `Coordinates sat far from the origin (around ${where}). Kiln shifted the mesh onto that anchor so it stays visible. Other scans share it and still line up.`,
    );
  }
  if (invalid > 0) {
    notes.push(
      `Replaced ${invalid.toLocaleString("en-US")} invalid vertex position${invalid === 1 ? "" : "s"} so they couldn't hide the model.`,
    );
  }
  if (collapsed > 0) {
    notes.push(
      `Ignored ${collapsed.toLocaleString("en-US")} vertex${collapsed === 1 ? "" : "es"} that sat impossibly far from the rest of this scan.`,
    );
  }
  return notes;
}

function stillAtSurvey(root: Object3D, survey: Anchor): boolean {
  const found = measure(root);
  return found.maxAbs > SHIFT_AT && distance(found.median, survey) < 100;
}

function withPositionShift<T>(anchor: Anchor, run: () => T): T {
  const Original = globalThis.Float32Array;
  const ox = anchor.x;
  const oy = anchor.y;
  const oz = anchor.z;
  function PatchedFloat32Array(this: Float32Array, data: ArrayBuffer | number | ArrayLike<number>) {
    if (typeof data === "number" || data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
      return new Original(data as number);
    }
    const source = data as ArrayLike<number>;
    const len = source.length ?? 0;
    const out = new Original(len);
    if (len >= 9 && len % 3 === 0 && looksWorldSized(source)) {
      for (let i = 0; i < len; i += 3) {
        const x = source[i] ?? 0;
        const y = source[i + 1] ?? 0;
        const z = source[i + 2] ?? 0;
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) patchedInvalid += 1;
        out[i] = Number.isFinite(x) ? x - ox : 0;
        out[i + 1] = Number.isFinite(y) ? y - oy : 0;
        out[i + 2] = Number.isFinite(z) ? z - oz : 0;
      }
      return out;
    }
    for (let i = 0; i < len; i += 1) {
      const value = source[i] ?? 0;
      out[i] = Number.isFinite(value) ? value : 0;
    }
    return out;
  }
  PatchedFloat32Array.prototype = Original.prototype;
  PatchedFloat32Array.BYTES_PER_ELEMENT = 4;
  globalThis.Float32Array = PatchedFloat32Array as unknown as Float32ArrayConstructor;
  try {
    return run();
  } finally {
    globalThis.Float32Array = Original;
  }
}

function looksWorldSized(source: ArrayLike<number>): boolean {
  const len = source.length;
  const stride = Math.max(3, (Math.floor(len / 96) || 1) * 3);
  for (let i = 0; i < len; i += stride) {
    const value = source[i];
    if (typeof value === "number" && Number.isFinite(value) && Math.abs(value) > SHIFT_AT) return true;
  }
  return false;
}

function surveyVertices(text: string): { anchor: Anchor | null; maxAbs: number } {
  const found: Anchor[] = [];
  let maxAbs = 0;
  const re = /^v\s+([^\s]+)\s+([^\s]+)\s+([^\s]+)/gm;
  let match: RegExpExecArray | null;
  let seen = 0;
  while ((match = re.exec(text)) && seen < 64) {
    seen += 1;
    const vertex = readMatch(match);
    if (!vertex) continue;
    found.push(vertex);
    maxAbs = Math.max(maxAbs, absAnchor(vertex));
  }
  if (maxAbs <= SHIFT_AT && text.length > 8_000) {
    for (let probe = 1; probe <= 12; probe += 1) {
      const start = Math.floor((text.length * probe) / 13);
      const slice = text.slice(start, start + 5_000);
      const hit = /(?:^|\n)v\s+([^\s]+)\s+([^\s]+)\s+([^\s]+)/.exec(slice);
      if (!hit) continue;
      const vertex = readMatch(hit);
      if (!vertex) continue;
      found.push(vertex);
      maxAbs = Math.max(maxAbs, absAnchor(vertex));
    }
  }
  return { anchor: found.length ? medianAnchor(found) : null, maxAbs };
}

function readMatch(match: RegExpExecArray): Anchor | null {
  const x = Number(match[1]);
  const y = Number(match[2]);
  const z = Number(match[3]);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  return { x, y, z };
}

function medianAnchor(points: Anchor[]): Anchor {
  return {
    x: median(points.map((point) => point.x)),
    y: median(points.map((point) => point.y)),
    z: median(points.map((point) => point.z)),
  };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[sorted.length >> 1] ?? 0;
}

function measure(root: Object3D): { maxAbs: number; median: Anchor } {
  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  let maxAbs = 0;
  eachPosition(root, (arr) => {
    const step = Math.max(3, (Math.floor(arr.length / 192) || 1) * 3);
    for (let i = 0; i < arr.length; i += step) {
      const x = arr[i] ?? 0;
      const y = arr[i + 1] ?? 0;
      const z = arr[i + 2] ?? 0;
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      maxAbs = Math.max(maxAbs, Math.abs(x), Math.abs(y), Math.abs(z));
      xs.push(x);
      ys.push(y);
      zs.push(z);
    }
  });
  return {
    maxAbs,
    median: {
      x: xs.length ? median(xs) : 0,
      y: ys.length ? median(ys) : 0,
      z: zs.length ? median(zs) : 0,
    },
  };
}

function shiftPositions(root: Object3D, anchor: Anchor) {
  if (![anchor.x, anchor.y, anchor.z].every(Number.isFinite)) return;
  eachPosition(root, (arr, attr, geometry) => {
    for (let i = 0; i < arr.length; i += 3) {
      const x = arr[i] ?? 0;
      const y = arr[i + 1] ?? 0;
      const z = arr[i + 2] ?? 0;
      arr[i] = Number.isFinite(x) ? x - anchor.x : 0;
      arr[i + 1] = Number.isFinite(y) ? y - anchor.y : 0;
      arr[i + 2] = Number.isFinite(z) ? z - anchor.z : 0;
    }
    attr.needsUpdate = true;
    geometry.boundingBox = null;
    geometry.boundingSphere = null;
  });
}

function zeroNonFinite(root: Object3D): number {
  let fixed = 0;
  eachPosition(root, (arr, attr, geometry) => {
    let dirty = false;
    for (let i = 0; i < arr.length; i += 3) {
      const x = arr[i] ?? 0;
      const y = arr[i + 1] ?? 0;
      const z = arr[i + 2] ?? 0;
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) continue;
      arr[i] = Number.isFinite(x) ? x : 0;
      arr[i + 1] = Number.isFinite(y) ? y : 0;
      arr[i + 2] = Number.isFinite(z) ? z : 0;
      dirty = true;
      fixed += 1;
    }
    if (!dirty) return;
    attr.needsUpdate = true;
    geometry.boundingBox = null;
    geometry.boundingSphere = null;
  });
  return fixed;
}

function collapseOutliers(root: Object3D): number {
  let collapsed = 0;
  eachPosition(root, (arr, attr, geometry) => {
    geometry.computeBoundingBox();
    const box = geometry.boundingBox;
    if (!box) return;
    const span = Math.max(box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z);
    if (!Number.isFinite(span) || span < OUTLIER_METERS * 2) return;
    const center = measure(root).median;
    let dirty = false;
    for (let i = 0; i < arr.length; i += 3) {
      const x = arr[i] ?? 0;
      const y = arr[i + 1] ?? 0;
      const z = arr[i + 2] ?? 0;
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      const far =
        Math.abs(x - center.x) > OUTLIER_METERS ||
        Math.abs(y - center.y) > OUTLIER_METERS ||
        Math.abs(z - center.z) > OUTLIER_METERS;
      if (!far) continue;
      arr[i] = center.x;
      arr[i + 1] = center.y;
      arr[i + 2] = center.z;
      dirty = true;
      collapsed += 1;
    }
    if (!dirty) return;
    attr.needsUpdate = true;
    geometry.boundingBox = null;
    geometry.boundingSphere = null;
  });
  return collapsed;
}

function eachPosition(root: Object3D, visit: (arr: Float32Array, attr: { needsUpdate: boolean }, geometry: BufferGeometry) => void) {
  root.traverse((obj) => {
    const geometry = (obj as { geometry?: BufferGeometry }).geometry;
    if (!geometry?.getAttribute) return;
    const attr = geometry.getAttribute("position");
    if (!attr || !("array" in attr) || !attr.array) return;
    visit(attr.array as Float32Array, attr, geometry);
  });
}

function distance(a: Anchor, b: Anchor): number {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.z - b.z));
}

function absAnchor(anchor: Anchor): number {
  return Math.max(Math.abs(anchor.x), Math.abs(anchor.y), Math.abs(anchor.z));
}

function fmt(value: number): string {
  if (!Number.isFinite(value)) return "0";
  if (Math.abs(value) >= 100) return String(Math.round(value));
  return String(Math.round(value * 100) / 100);
}
