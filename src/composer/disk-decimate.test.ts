import assert from "node:assert/strict";
import test from "node:test";
import { clearRebaseAnchor } from "./rebase.ts";
import { decimatedWebGlb } from "./disk-decimate.ts";
import { enableDiskDecimate } from "./format.ts";

test("a dense GLB becomes a meshopt web GLB without keeping the full triangle count", async () => {
  clearRebaseAnchor();
  enableDiskDecimate();
  const file = gridGlb(48);
  const result = await decimatedWebGlb(file, () => undefined, 180);
  assert.ok(result.triangles > 20);
  assert.ok(result.triangles < 48 * 48 * 2);
  const view = new DataView(result.bytes.buffer, result.bytes.byteOffset, result.bytes.byteLength);
  assert.equal(view.getUint32(0, true), 0x46546c67);
  const jsonLength = view.getUint32(12, true);
  const json = new TextDecoder().decode(result.bytes.subarray(20, 20 + jsonLength));
  assert.match(json, /"meshes"/);
  assert.match(json, /EXT_meshopt_compression/);
  assert.match(result.notes.join(" "), /Decimated/);
});

function gridGlb(cells: number) {
  const stride = cells + 1;
  const positions = new Float32Array(stride * stride * 3);
  const uvs = new Float32Array(stride * stride * 2);
  let vertex = 0;
  for (let y = 0; y <= cells; y += 1) {
    for (let x = 0; x <= cells; x += 1) {
      positions[vertex * 3] = x;
      positions[vertex * 3 + 1] = 0;
      positions[vertex * 3 + 2] = y;
      uvs[vertex * 2] = (x / cells) * 0.02;
      uvs[vertex * 2 + 1] = (y / cells) * 0.02;
      vertex += 1;
    }
  }
  const indices = new Uint32Array(cells * cells * 6);
  let corner = 0;
  for (let y = 0; y < cells; y += 1) {
    for (let x = 0; x < cells; x += 1) {
      const a = y * stride + x;
      indices[corner++] = a;
      indices[corner++] = a + 1;
      indices[corner++] = a + stride + 1;
      indices[corner++] = a;
      indices[corner++] = a + stride + 1;
      indices[corner++] = a + stride;
    }
  }
  const bin = new Uint8Array(positions.byteLength + uvs.byteLength + indices.byteLength);
  bin.set(new Uint8Array(positions.buffer), 0);
  bin.set(new Uint8Array(uvs.buffer), positions.byteLength);
  bin.set(new Uint8Array(indices.buffer), positions.byteLength + uvs.byteLength);
  const json = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2, mode: 4 }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: positions.length / 3, type: "VEC3" },
      { bufferView: 1, componentType: 5126, count: uvs.length / 2, type: "VEC2" },
      { bufferView: 2, componentType: 5125, count: indices.length, type: "SCALAR" },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positions.byteLength },
      { buffer: 0, byteOffset: positions.byteLength, byteLength: uvs.byteLength },
      { buffer: 0, byteOffset: positions.byteLength + uvs.byteLength, byteLength: indices.byteLength },
    ],
    buffers: [{ byteLength: bin.byteLength }],
  };
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  const total = 12 + 8 + jsonBytes.length + jsonPad + 8 + bin.byteLength;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonBytes.length + jsonPad, true);
  view.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20);
  out.fill(0x20, 20 + jsonBytes.length, 20 + jsonBytes.length + jsonPad);
  const binHeader = 20 + jsonBytes.length + jsonPad;
  view.setUint32(binHeader, bin.byteLength, true);
  view.setUint32(binHeader + 4, 0x004e4942, true);
  out.set(bin, binHeader + 8);
  return new File([out], "grid.glb");
}
