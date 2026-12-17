export type ObjCensus = {
  vertices: number;
  faces: number;
  points: number;
  lines: number;
};

/** Wavefront keywords some scanners write in capitals, or with old Mac line breaks. */
export function prepareObjText(text: string): string {
  let body = text;
  if (body.charCodeAt(0) === 0xfeff) body = body.slice(1);
  if (body.includes("\0")) body = body.replaceAll("\0", "");
  if (!body.includes("\n") && body.includes("\r")) body = body.replaceAll("\r", "\n");
  if (body.includes("\\\n")) body = body.replace(/\\\s*\n/g, " ");
  if (hasUppercaseKeywords(body)) {
    body = body.replace(/^(?:vn|vt|usemtl|mtllib|usemap|v|f|o|g|s|l|p)\b/gim, (word) => word.toLowerCase());
  }
  return body;
}

export function censusObj(text: string): ObjCensus {
  const census: ObjCensus = { vertices: 0, faces: 0, points: 0, lines: 0 };
  const n = text.length;
  let i = 0;
  while (i < n) {
    const code = text.charCodeAt(i);
    if (code === 10 || code === 13 || code === 32 || code === 9) {
      i += 1;
      continue;
    }
    if (code === 35) {
      i = nextLine(text, i);
      continue;
    }
    const start = i;
    i = nextLine(text, i);
    const end = text.charCodeAt(i - 1) === 10 || text.charCodeAt(i - 1) === 13 ? i - 1 : i;
    const line = text.slice(start, end);
    const word = firstWord(line);
    if (word === "v") census.vertices += 1;
    else if (word === "f") census.faces += 1;
    else if (word === "p") census.points += 1;
    else if (word === "l") census.lines += 1;
  }
  return census;
}

export function emptyObjMessage(name: string, census: ObjCensus): string {
  if (census.faces > 0) {
    return `${name} has ${census.faces.toLocaleString("en-US")} face lines, but Kiln could not build triangles from them.`;
  }
  if (census.points > 0) {
    return `${name} is a point cloud (${census.points.toLocaleString("en-US")} points), not a triangle mesh. The photos in the folder belong to a mesh export.`;
  }
  if (census.lines > 0) {
    return `${name} has lines but no triangles. Kiln needs a mesh, not a wireframe.`;
  }
  if (census.vertices > 0) {
    return `${name} has ${census.vertices.toLocaleString("en-US")} vertices and no faces. It is a point list, not a mesh. Export the triangles from the scanner.`;
  }
  return `${name} did not contain any triangles. It may be empty, or not a text OBJ.`;
}

function hasUppercaseKeywords(text: string): boolean {
  return /^(?:VN|VT|USEMTL|MTLLIB|USEMAP|V|F|O|G|S|L|P)\b/m.test(text);
}

function nextLine(text: string, index: number): number {
  const n = text.length;
  let i = index;
  while (i < n) {
    const code = text.charCodeAt(i);
    if (code === 10 || code === 13) return i + 1;
    i += 1;
  }
  return n;
}

function firstWord(line: string): string {
  let i = 0;
  while (i < line.length && (line.charCodeAt(i) === 32 || line.charCodeAt(i) === 9)) i += 1;
  const start = i;
  while (i < line.length) {
    const code = line.charCodeAt(i);
    if (code === 32 || code === 9 || code === 13) break;
    i += 1;
  }
  return line.slice(start, i).toLowerCase();
}
