export type Measured = {
  id: string;
  w: number;
  h: number;
  d: number;
  x: number;
  y: number;
  z: number;
  bulk: number;
};

export const COMPOSITION_NAMES = ["Garden", "Forest", "Multiverse"] as const;
export type CompositionName = (typeof COMPOSITION_NAMES)[number];

export type Pose = { id: string; x: number; y: number; z: number };

function gapOf(pieces: Measured[]) {
  const widths = pieces.map((piece) => Math.min(piece.w, piece.h, piece.d)).sort((a, b) => a - b);
  const mid = widths[Math.floor(widths.length / 2)] ?? 1;
  return Math.max(mid * 0.22, 1e-4);
}

function byBulk(pieces: Measured[]) {
  return [...pieces].sort((a, b) => b.bulk - a.bulk || a.id.localeCompare(b.id));
}

function mean(values: number[]) {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

/** Largest piece in the middle, the rest alternating to either side. */
function aroundCenter(pieces: Measured[]) {
  const ordered = byBulk(pieces);
  const placed: Measured[] = [];
  ordered.forEach((piece, index) => {
    if (index % 2 === 0) placed.push(piece);
    else placed.unshift(piece);
  });
  return placed;
}

function garden(pieces: Measured[]): Pose[] {
  const ordered = aroundCenter(pieces);
  const gap = gapOf(pieces);
  const span = ordered.reduce((sum, piece) => sum + piece.w, 0) + gap * Math.max(0, ordered.length - 1);
  let cursor = mean(pieces.map((piece) => piece.x)) - span / 2;
  return ordered.map((piece) => {
    cursor += piece.w / 2;
    const x = cursor;
    cursor += piece.w / 2 + gap;
    return { id: piece.id, x, y: piece.y, z: piece.z };
  });
}

function forest(pieces: Measured[]): Pose[] {
  const ordered = aroundCenter(pieces);
  const gap = gapOf(pieces);
  const columns = Math.max(1, Math.ceil(Math.sqrt(ordered.length)));
  const rows: Measured[][] = [];
  for (let index = 0; index < ordered.length; index += columns) rows.push(ordered.slice(index, index + columns));
  const rowHeights = rows.map((row) => Math.max(...row.map((piece) => piece.h)));
  const totalHeight = rowHeights.reduce((sum, height) => sum + height, 0) + gap * Math.max(0, rows.length - 1);
  let y = mean(pieces.map((piece) => piece.y)) + totalHeight / 2;
  return rows.flatMap((row, index) => {
    const height = rowHeights[index] ?? 0;
    y -= height / 2;
    const rowY = y;
    y -= height / 2 + gap;
    const width = row.reduce((sum, piece) => sum + piece.w, 0) + gap * Math.max(0, row.length - 1);
    let cursor = mean(pieces.map((piece) => piece.x)) - width / 2;
    return row.map((piece) => {
      cursor += piece.w / 2;
      const x = cursor;
      cursor += piece.w / 2 + gap;
      return { id: piece.id, x, y: rowY, z: piece.z };
    });
  });
}

function multiverse(pieces: Measured[]): Pose[] {
  const ordered = byBulk(pieces);
  const gap = gapOf(pieces);
  const layerCount = Math.max(1, Math.ceil(Math.cbrt(ordered.length)));
  const perLayer = Math.ceil(ordered.length / layerCount);
  const layers: Measured[][] = [];
  for (let index = 0; index < ordered.length; index += perLayer) layers.push(ordered.slice(index, index + perLayer));
  const layerDepths = layers.map((layer) => Math.max(...layer.map((piece) => piece.d)));
  const totalDepth = layerDepths.reduce((sum, depth) => sum + depth, 0) + gap * Math.max(0, layers.length - 1);
  let z = mean(pieces.map((piece) => piece.z)) - totalDepth / 2;
  return layers.flatMap((layer, index) => {
    const depth = layerDepths[index] ?? 0;
    z += depth / 2;
    const layerZ = z;
    z += depth / 2 + gap;
    return forest(layer).map((pose) => ({ ...pose, z: layerZ }));
  });
}

/** Moves only the position fields named by the arrangement. Y and Z stay put in Garden; Z stays put in Forest. */
export function composeLayout(pieces: Measured[], style: number): { name: CompositionName; poses: Pose[] } {
  const name = COMPOSITION_NAMES[((style % 3) + 3) % 3] ?? "Garden";
  const free = pieces.filter((piece) => piece.w > 0 && piece.h > 0 && piece.d > 0);
  if (name === "Forest") return { name, poses: forest(free) };
  if (name === "Multiverse") return { name, poses: multiverse(free) };
  return { name, poses: garden(free) };
}
