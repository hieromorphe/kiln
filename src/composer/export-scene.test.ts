import assert from "node:assert/strict";
import test from "node:test";
import { sealGlbImages } from "./glb-seal.ts";

test("a GLB image data URL is packed into the binary instead of a separate file", () => {
  const pixels = new Uint8Array([1, 2, 3, 4]);
  let binary = "";
  for (const byte of pixels) binary += String.fromCharCode(byte);
  const uri = `data:image/png;base64,${btoa(binary)}`;
  const json = JSON.stringify({
    asset: { version: "2.0" },
    buffers: [{ byteLength: 4, uri: "data:application/octet-stream;base64,AAAA" }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 4 }],
    images: [{ uri, mimeType: "image/png" }],
  });
  const jsonBytes = new TextEncoder().encode(json);
  const jsonPad = (4 - (jsonBytes.byteLength % 4)) % 4;
  const bin = new Uint8Array([9, 9, 9, 9]);
  const total = 12 + 8 + jsonBytes.byteLength + jsonPad + 8 + bin.byteLength;
  const glb = new ArrayBuffer(total);
  const view = new DataView(glb);
  const bytes = new Uint8Array(glb);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonBytes.byteLength + jsonPad, true);
  view.setUint32(16, 0x4e4f534a, true);
  bytes.set(jsonBytes, 20);
  bytes.fill(0x20, 20 + jsonBytes.byteLength, 20 + jsonBytes.byteLength + jsonPad);
  const binHeader = 20 + jsonBytes.byteLength + jsonPad;
  view.setUint32(binHeader, bin.byteLength, true);
  view.setUint32(binHeader + 4, 0x004e4942, true);
  bytes.set(bin, binHeader + 8);

  const sealed = sealGlbImages(glb);
  const sealedView = new DataView(sealed);
  const jsonLength = sealedView.getUint32(12, true);
  const packed = JSON.parse(new TextDecoder().decode(new Uint8Array(sealed, 20, jsonLength))) as {
    images?: Array<{ uri?: string; bufferView?: number }>;
    buffers?: Array<{ uri?: string }>;
  };
  assert.equal(packed.images?.[0]?.uri, undefined);
  assert.equal(typeof packed.images?.[0]?.bufferView, "number");
  assert.equal(packed.buffers?.[0]?.uri, undefined);
});
