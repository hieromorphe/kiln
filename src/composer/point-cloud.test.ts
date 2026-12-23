import assert from "node:assert/strict";
import test from "node:test";
import { BoxGeometry, BufferAttribute, BufferGeometry, Group, Mesh, MeshStandardMaterial, Points, PointsMaterial, Texture, Vector3 } from "three";
import { countPoints, countTriangles, fitPointSize, isPoints, syncPointPixels } from "./materials.ts";
import { mapUv, replaceMeshesWithPoints } from "./point-cloud.ts";

test("a mesh becomes points and keeps its material color", async () => {
  const root = new Group();
  const material = new MeshStandardMaterial({ color: 0x3366ff, vertexColors: false });
  root.add(new Mesh(new BoxGeometry(1, 1, 1), material));
  const swap = await replaceMeshesWithPoints(root, 100);
  assert.equal(countTriangles(root), 0);
  assert.ok(swap.points > 0);
  assert.ok(swap.points <= 24);
  root.traverse((obj) => {
    if (!isPoints(obj)) return;
    const color = obj.geometry.getAttribute("color");
    assert.ok(Math.abs(color.getX(0) - material.color.r) < 1e-4);
    assert.ok(Math.abs(color.getY(0) - material.color.g) < 1e-4);
    assert.ok(Math.abs(color.getZ(0) - material.color.b) < 1e-4);
  });
});

test("vertex colors are kept when the mesh uses them", async () => {
  const geometry = new BoxGeometry(1, 1, 1);
  const position = geometry.getAttribute("position");
  const colors = new Float32Array(position.count * 3);
  for (let i = 0; i < position.count; i += 1) {
    colors[i * 3] = 0.2;
    colors[i * 3 + 1] = 0.8;
    colors[i * 3 + 2] = 0.4;
  }
  geometry.setAttribute("color", new BufferAttribute(colors, 3));
  const root = new Group();
  root.add(new Mesh(geometry, new MeshStandardMaterial({ color: 0xffffff, vertexColors: true })));
  await replaceMeshesWithPoints(root);
  root.traverse((obj) => {
    if (!isPoints(obj)) return;
    const color = obj.geometry.getAttribute("color");
    assert.ok(Math.abs(color.getX(0) - 0.2) < 1e-4);
    assert.ok(Math.abs(color.getY(0) - 0.8) < 1e-4);
    assert.ok(Math.abs(color.getZ(0) - 0.4) < 1e-4);
  });
});

test("a nested mesh stays in the scene after the parents become points", async () => {
  const root = new Group();
  const parent = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial({ color: 0xffffff }));
  const child = new Mesh(new BoxGeometry(0.2, 0.2, 0.2), new MeshStandardMaterial({ color: 0x00ff00 }));
  child.position.set(0, 2, 0);
  parent.add(child);
  root.add(parent);
  const swap = await replaceMeshesWithPoints(root);
  assert.equal(countTriangles(root), 0);
  assert.equal(countPoints(root), 48);
  assert.equal(swap.detached.length, 2);
  root.updateWorldMatrix(true, true);
  const ys: number[] = [];
  root.traverse((obj) => {
    if (!isPoints(obj)) return;
    const position = obj.geometry.getAttribute("position");
    for (let i = 0; i < position.count; i += 1) {
      const point = new Vector3(position.getX(i), position.getY(i), position.getZ(i)).applyMatrix4(obj.matrixWorld);
      ys.push(point.y);
    }
  });
  assert.ok(ys.some((y) => y > 1.5));
  assert.ok(ys.some((y) => y < 1));
});

test("a dense mesh is thinned to the point budget", async () => {
  const root = new Group();
  root.add(new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial()));
  const swap = await replaceMeshesWithPoints(root, 5);
  assert.ok(swap.source > swap.points);
  assert.equal(swap.points, 5);
});

test("a mesh with two materials samples both colors", async () => {
  const geometry = new BoxGeometry(1, 1, 1);
  const index = geometry.getIndex();
  assert.ok(index);
  geometry.clearGroups();
  const half = Math.floor(index.count / 2);
  geometry.addGroup(0, half, 0);
  geometry.addGroup(half, index.count - half, 1);
  const red = new MeshStandardMaterial({ color: 0xff0000 });
  const blue = new MeshStandardMaterial({ color: 0x0000ff });
  const root = new Group();
  root.add(new Mesh(geometry, [red, blue]));
  await replaceMeshesWithPoints(root);
  const seen = new Set<string>();
  root.traverse((obj) => {
    if (!isPoints(obj)) return;
    const color = obj.geometry.getAttribute("color");
    for (let i = 0; i < color.count; i += 1) {
      seen.add(color.getX(i) > color.getZ(i) ? "red" : "blue");
    }
  });
  assert.ok(seen.has("red"));
  assert.ok(seen.has("blue"));
});

test("a sharper still view cannot shrink a point below one screen pixel", () => {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0]), 3));
  const root = new Group();
  root.add(new Points(geometry, new PointsMaterial({ size: 0.001, sizeAttenuation: true })));
  fitPointSize(root);
  const material = (root.children[0] as Points).material as PointsMaterial;
  const shader = {
    uniforms: {} as { uMinPoint?: { value: number } },
    vertexShader: "uniform float size;\nvoid main() {\n\tgl_PointSize = size;\n\t#include <logdepthbuf_vertex>\n}\n",
  };
  material.onBeforeCompile(shader as never, {} as never);
  assert.match(shader.vertexShader, /gl_PointSize = max\(gl_PointSize, uMinPoint\)/);
  syncPointPixels(root, 1);
  assert.equal(shader.uniforms.uMinPoint?.value, 1);
  syncPointPixels(root, 1.5);
  assert.equal(shader.uniforms.uMinPoint?.value, 1.5);
});

test("point colors follow the texture transform the mesh uses", () => {
  const texture = new Texture();
  texture.repeat.set(0.5, 0.25);
  texture.offset.set(0.25, 0.2);
  texture.flipY = false;
  texture.updateMatrix();
  const [u, v] = mapUv(0, 0, texture);
  assert.ok(Math.abs(u - 0.25) < 1e-4);
  assert.ok(Math.abs(v - 0.2) < 1e-4);
  texture.flipY = true;
  const flipped = mapUv(0, 0, texture);
  assert.ok(Math.abs(flipped[0] - 0.25) < 1e-4);
  assert.ok(Math.abs(flipped[1] - 0.8) < 1e-4);
});
