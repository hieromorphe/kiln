import assert from "node:assert/strict";
import test from "node:test";
import { Box3, Vector3 } from "three";
import { clearRebaseAnchor } from "./rebase.ts";
import { decimateObjFile, decimateTargetFor } from "./decimate-obj.ts";
import { MAX_OBJ_BYTES, WARN_OBJ_BYTES } from "./format.ts";

test("auto decimation only starts past the OBJ text limit", () => {
  assert.equal(decimateTargetFor("auto", MAX_OBJ_BYTES), null);
  assert.equal(decimateTargetFor("auto", MAX_OBJ_BYTES + 1), 1_000_000);
  assert.equal(decimateTargetFor("off", MAX_OBJ_BYTES + 1), null);
  assert.equal(decimateTargetFor("500000", WARN_OBJ_BYTES), 500_000);
});

test("a dense grid is thinned and kept", async () => {
  clearRebaseAnchor();
  const file = new File([gridObj(48, 0, 0)], "grid.obj", { type: "text/plain" });
  const result = await decimateObjFile(file, 180, () => undefined);
  assert.ok(result.sourceTriangles > 1000);
  assert.ok(result.triangles > 20);
  assert.ok(result.triangles < result.sourceTriangles);
  assert.match(result.notes.join(" "), /Decimated/);
});

test("georeferenced vertices are shifted before welding", async () => {
  clearRebaseAnchor();
  const file = new File([gridObj(6, 500_000, 400_000)], "geo.obj", { type: "text/plain" });
  const result = await decimateObjFile(file, 100_000, () => undefined);
  const box = new Box3().setFromObject(result.object);
  const size = box.getSize(new Vector3());
  assert.ok(box.min.x > -100 && box.max.x < 100, `x stayed georeferenced: ${box.min.x}..${box.max.x}`);
  assert.ok(size.x > 1 && size.z > 1);
  clearRebaseAnchor();
});

function gridObj(cells: number, originX: number, originZ: number) {
  const lines: string[] = ["# grid"];
  for (let y = 0; y <= cells; y += 1) {
    for (let x = 0; x <= cells; x += 1) {
      lines.push(`v ${originX + x} 0 ${originZ + y}`);
    }
  }
  const stride = cells + 1;
  for (let y = 0; y < cells; y += 1) {
    for (let x = 0; x < cells; x += 1) {
      const a = y * stride + x + 1;
      lines.push(`f ${a} ${a + 1} ${a + stride + 1} ${a + stride}`);
    }
  }
  return lines.join("\n");
}
