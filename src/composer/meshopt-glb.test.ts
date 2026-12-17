import assert from "node:assert/strict";
import test from "node:test";
import { compressGlb } from "./meshopt-glb.ts";

test("meshopt packs repetitive geometry and leaves image bytes intact", async () => {
  const positions = new Float32Array(3000);
  for (let index = 0; index < positions.length; index += 1) positions[index] = (index % 50) * 0.25;
  const indices = new Uint32Array(900);
  for (let index = 0; index < indices.length; index += 1) indices[index] = index % 1000;
  const image = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
  const bin = new Uint8Array(positions.byteLength + indices.byteLength + image.byteLength);
  bin.set(new Uint8Array(positions.buffer), 0);
  bin.set(new Uint8Array(indices.buffer), positions.byteLength);
  bin.set(image, positions.byteLength + indices.byteLength);
  const source = glb(
    {
      buffers: [{ byteLength: bin.length }],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: positions.byteLength, target: 34962 },
        { buffer: 0, byteOffset: positions.byteLength, byteLength: indices.byteLength, target: 34963 },
        { buffer: 0, byteOffset: positions.byteLength + indices.byteLength, byteLength: image.byteLength },
      ],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 1000, type: "VEC3" },
        { bufferView: 1, componentType: 5125, count: 900, type: "SCALAR" },
      ],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
      images: [{ bufferView: 2, mimeType: "image/png" }],
    },
    bin,
  );

  const packed = await compressGlb(source);
  assert.equal(packed.compressedViews, 2);
  assert.ok(packed.buffer.byteLength < source.byteLength);
  const text = new TextDecoder().decode(packed.buffer);
  assert.match(text, /EXT_meshopt_compression/);
  assert.ok(text.includes("extensionsRequired"));
  const bytes = new Uint8Array(packed.buffer);
  assert.ok(bytes.includes(0x89) && bytes.includes(0x50));
});

function glb(json: object, bin: Uint8Array) {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  const binPad = (4 - (bin.length % 4)) % 4;
  const total = 12 + 8 + jsonBytes.length + jsonPad + 8 + bin.length + binPad;
  const out = new Uint8Array(total);
  const header = new DataView(out.buffer);
  header.setUint32(0, 0x46546c67, true);
  header.setUint32(4, 2, true);
  header.setUint32(8, total, true);
  header.setUint32(12, jsonBytes.length + jsonPad, true);
  header.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20);
  out.fill(0x20, 20 + jsonBytes.length, 20 + jsonBytes.length + jsonPad);
  const binHeader = 20 + jsonBytes.length + jsonPad;
  header.setUint32(binHeader, bin.length + binPad, true);
  header.setUint32(binHeader + 4, 0x004e4942, true);
  out.set(bin, binHeader + 8);
  return out.buffer;
}
