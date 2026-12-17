import assert from "node:assert/strict";
import test from "node:test";
import { composeLayout, type Measured } from "./compose.ts";

const pieces: Measured[] = [
  { id: "tall", w: 2, h: 4, d: 2, x: 10, y: 3, z: 8, bulk: 16 },
  { id: "wide", w: 4, h: 1, d: 1, x: 0, y: 1, z: 2, bulk: 20 },
  { id: "small", w: 1, h: 1, d: 1, x: -4, y: 5, z: -6, bulk: 1 },
];

test("garden moves only x and keeps each model's y and z", () => {
  const layout = composeLayout(pieces, 0);
  assert.equal(layout.name, "Garden");
  for (const piece of pieces) {
    const pose = layout.poses.find((item) => item.id === piece.id);
    assert.ok(pose);
    assert.equal(pose.y, piece.y);
    assert.equal(pose.z, piece.z);
  }
  const wide = layout.poses.find((item) => item.id === "wide");
  const tall = layout.poses.find((item) => item.id === "tall");
  assert.ok(wide && tall);
  assert.ok(Math.abs(wide.x - tall.x) >= 2 + 1);
});

test("forest moves x and y and keeps z", () => {
  const layout = composeLayout(pieces, 1);
  assert.equal(layout.name, "Forest");
  for (const piece of pieces) {
    const pose = layout.poses.find((item) => item.id === piece.id);
    assert.ok(pose);
    assert.equal(pose.z, piece.z);
  }
  const ys = new Set(layout.poses.map((pose) => pose.y));
  assert.ok(ys.size > 1);
});

test("multiverse separates the pieces on z as well", () => {
  const layout = composeLayout(pieces, 2);
  assert.equal(layout.name, "Multiverse");
  const zs = layout.poses.map((pose) => pose.z);
  assert.ok(Math.max(...zs) - Math.min(...zs) > 0);
});

test("the same scans always produce the same scene", () => {
  assert.deepEqual(composeLayout(pieces, 0), composeLayout(pieces, 3));
});
