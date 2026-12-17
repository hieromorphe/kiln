import assert from "node:assert/strict";
import test from "node:test";
import { Box3, Vector3 } from "three";
import { decimateGltfBundle } from "./decimate-gltf.ts";
import { clearRebaseAnchor } from "./rebase.ts";

test("a dense GLB grid is thinned and kept", async () => {
  clearRebaseAnchor();
  const file = gridGlb(48, 0, 0, 0);
  const result = await decimateGltfBundle(file, [], 180, () => undefined);
  assert.ok(result.triangles > 20);
  assert.ok(result.triangles < 48 * 48 * 2);
  assert.match(result.notes.join(" "), /Decimated/);
  const box = new Box3().setFromObject(result.object);
  const size = box.getSize(new Vector3());
  assert.ok(size.x > 10 && size.z > 10);
});

test("a translated GLB keeps its offset and a far scan is shifted", async () => {
  clearRebaseAnchor();
  const near = await decimateGltfBundle(gridGlb(4, 3, 0, 0), [], 10_000, () => undefined);
  const nearBox = new Box3().setFromObject(near.object);
  assert.ok(nearBox.min.x > 2 && nearBox.min.x < 4, `expected a local offset, got ${nearBox.min.x}`);

  clearRebaseAnchor();
  const far = await decimateGltfBundle(gridGlb(4, 500_000, 0, 400_000), [], 10_000, () => undefined);
  const farBox = new Box3().setFromObject(far.object);
  assert.ok(farBox.min.x > -100 && farBox.max.x < 100, `x stayed georeferenced: ${farBox.min.x}..${farBox.max.x}`);
  assert.match(far.notes.join(" "), /anchor|shifted|origin/i);
  clearRebaseAnchor();
});

test("draco GLBs are refused with a way forward", async () => {
  const file = glb(
    {
      extensionsUsed: ["KHR_draco_mesh_compression"],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, extensions: { KHR_draco_mesh_compression: { bufferView: 0 } } }] }],
      buffers: [{ byteLength: 4 }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 4 }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 1, type: "VEC3" }],
    },
    new Uint8Array(4),
  );
  await assert.rejects(() => decimateGltfBundle(file, [], 1000, () => undefined), /Draco or meshopt/);
});

function gridGlb(cells: number, originX: number, originY: number, originZ: number) {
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
  const positionView = { buffer: 0, byteOffset: 0, byteLength: positions.byteLength };
  const uvView = { buffer: 0, byteOffset: positions.byteLength, byteLength: uvs.byteLength };
  const indexView = { buffer: 0, byteOffset: positions.byteLength + uvs.byteLength, byteLength: indices.byteLength };
  return glb(
    {
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0, translation: [originX, originY, originZ] }],
      meshes: [
        {
          primitives: [
            {
              attributes: { POSITION: 0, TEXCOORD_0: 1 },
              indices: 2,
              material: 0,
              mode: 4,
            },
          ],
        },
      ],
      materials: [{ name: "scan", pbrMetallicRoughness: { baseColorFactor: [0.8, 0.7, 0.6, 1] } }],
      accessors: [
        { bufferView: 0, componentType: 5126, count: vertex, type: "VEC3" },
        { bufferView: 1, componentType: 5126, count: vertex, type: "VEC2" },
        { bufferView: 2, componentType: 5125, count: indices.length, type: "SCALAR" },
      ],
      bufferViews: [positionView, uvView, indexView],
      buffers: [{ byteLength: bin.length }],
    },
    bin,
  );
}

function glb(json: object, bin: Uint8Array) {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  const binPad = (4 - (bin.length % 4)) % 4;
  const total = 12 + 8 + jsonBytes.length + jsonPad + 8 + bin.length + binPad;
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
  view.setUint32(binHeader, bin.length + binPad, true);
  view.setUint32(binHeader + 4, 0x004e4942, true);
  out.set(bin, binHeader + 8);
  return new File([out], "scan.glb", { type: "model/gltf-binary" });
}
