import assert from "node:assert/strict";
import test from "node:test";
import { censusObj, emptyObjMessage, prepareObjText } from "./obj-text.ts";

test("uppercase face keywords become readable", () => {
  const prepared = prepareObjText("V 0 1 2\nF 1 2 3\n");
  assert.match(prepared, /^v /);
  assert.match(prepared, /\nf /);
  assert.equal(censusObj(prepared).faces, 1);
});

test("a vertex list is not described as an empty file", () => {
  const census = censusObj("v 0 0 0\nv 1 0 0\n");
  assert.equal(census.vertices, 2);
  assert.equal(census.faces, 0);
  assert.match(emptyObjMessage("scan.obj", census), /no faces/);
});

test("a point cloud is named as a point cloud", () => {
  const census = censusObj("v 0 0 0\np 1\n");
  assert.match(emptyObjMessage("scan.obj", census), /point cloud/);
});
