const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

type GlbImage = { uri?: string; mimeType?: string; bufferView?: number };
type GlbJson = {
  buffers?: Array<{ byteLength?: number; uri?: string }>;
  bufferViews?: Array<{ buffer?: number; byteOffset?: number; byteLength: number }>;
  images?: GlbImage[];
};

/** Keep every texture inside the GLB binary. A saved GLB must not point at a jpg or png beside it. */
export function sealGlbImages(glb: ArrayBuffer): ArrayBuffer {
  const view = new DataView(glb);
  if (glb.byteLength < 20 || view.getUint32(0, true) !== GLB_MAGIC) return glb;
  if (view.getUint32(16, true) !== CHUNK_JSON) return glb;
  const jsonLength = view.getUint32(12, true);
  const jsonStart = 20;
  if (jsonStart + jsonLength > glb.byteLength) return glb;
  let json: GlbJson;
  try {
    json = JSON.parse(new TextDecoder().decode(new Uint8Array(glb, jsonStart, jsonLength)).replace(/\0+$/g, "")) as GlbJson;
  } catch {
    return glb;
  }
  const binHeader = jsonStart + jsonLength;
  let bin = new Uint8Array(0);
  if (binHeader + 8 <= glb.byteLength && view.getUint32(binHeader + 4, true) === CHUNK_BIN) {
    const binLength = view.getUint32(binHeader, true);
    bin = new Uint8Array(glb.slice(binHeader + 8, binHeader + 8 + binLength));
  }
  const pieces: Uint8Array[] = [bin];
  let cursor = bin.byteLength;
  let changed = false;
  if (!json.bufferViews) json.bufferViews = [];
  for (const image of json.images ?? []) {
    const uri = image.uri;
    if (!uri) continue;
    if (uri.startsWith("data:")) {
      const bytes = dataUrlBytes(uri);
      if (!bytes) continue;
      const pad = (4 - (cursor % 4)) % 4;
      if (pad) {
        pieces.push(new Uint8Array(pad));
        cursor += pad;
      }
      json.bufferViews.push({ buffer: 0, byteOffset: cursor, byteLength: bytes.byteLength });
      image.bufferView = json.bufferViews.length - 1;
      image.mimeType = image.mimeType || (uri.startsWith("data:image/jpeg") ? "image/jpeg" : "image/png");
      delete image.uri;
      pieces.push(bytes);
      cursor += bytes.byteLength;
      changed = true;
      continue;
    }
    if (image.bufferView != null) {
      delete image.uri;
      changed = true;
    }
  }
  if (json.buffers?.[0]?.uri) {
    delete json.buffers[0].uri;
    changed = true;
  }
  if (!changed) return glb;
  const binOut = concatBytes(pieces);
  if (json.buffers?.[0]) json.buffers[0].byteLength = binOut.byteLength;
  else json.buffers = [{ byteLength: binOut.byteLength }];
  return writeGlb(json, binOut);
}

function dataUrlBytes(uri: string): Uint8Array | null {
  const comma = uri.indexOf(",");
  if (comma < 0) return null;
  const body = uri.slice(comma + 1);
  if (uri.slice(0, comma).includes(";base64")) {
    const binary = atob(body);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  }
  return new TextEncoder().encode(decodeURIComponent(body));
}

function concatBytes(pieces: Uint8Array[]): Uint8Array {
  const length = pieces.reduce((sum, piece) => sum + piece.byteLength, 0);
  const out = new Uint8Array(length);
  let offset = 0;
  for (const piece of pieces) {
    out.set(piece, offset);
    offset += piece.byteLength;
  }
  return out;
}

function writeGlb(json: GlbJson, bin: Uint8Array): ArrayBuffer {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonPad = (4 - (jsonBytes.byteLength % 4)) % 4;
  const binPad = (4 - (bin.byteLength % 4)) % 4;
  const total = 12 + 8 + jsonBytes.byteLength + jsonPad + 8 + bin.byteLength + binPad;
  const out = new ArrayBuffer(total);
  const view = new DataView(out);
  const bytes = new Uint8Array(out);
  view.setUint32(0, GLB_MAGIC, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonBytes.byteLength + jsonPad, true);
  view.setUint32(16, CHUNK_JSON, true);
  bytes.set(jsonBytes, 20);
  bytes.fill(0x20, 20 + jsonBytes.byteLength, 20 + jsonBytes.byteLength + jsonPad);
  const binHeader = 20 + jsonBytes.byteLength + jsonPad;
  view.setUint32(binHeader, bin.byteLength + binPad, true);
  view.setUint32(binHeader + 4, CHUNK_BIN, true);
  bytes.set(bin, binHeader + 8);
  return out;
}
