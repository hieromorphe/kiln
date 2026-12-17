import assert from "node:assert/strict";
import test from "node:test";
import { planUpscale, unsharpRGBA, modelFileUrl, DESKTOP_MAX_EDGE } from "./upscale-image.ts";

test("desktop and the site both point at the bundled model files", () => {
  assert.equal(
    modelFileUrl({ origin: "https://kiln.local", href: "https://kiln.local/" }, "/", "fast", 2),
    "https://kiln.local/models/slim-2x/model.json",
  );
  assert.equal(
    modelFileUrl({ origin: "kiln-app://local", href: "kiln-app://local/assets/upscale.js" }, "./", "high", 4),
    "kiln-app://local/models/medium-4x/model.json",
  );
  assert.equal(
    modelFileUrl({ origin: "null", href: "file:///C:/Kiln/renderer/index.html" }, "./", "fast", 2),
    "kiln-app://local/models/slim-2x/model.json",
  );
  assert.equal(
    modelFileUrl({ origin: "null", href: "file:///C:/Kiln/renderer/assets/upscale.js" }, "./", "fast", 4),
    "kiln-app://local/models/slim-4x/model.json",
  );
});

test("4× is kept when the result stays under 4096", () => {
  const plan = planUpscale(512, 256, 4, false);
  assert.equal(plan.kind, "ai");
  if (plan.kind !== "ai") return;
  assert.equal(plan.scale, 4);
  assert.equal(plan.limited, false);
});

test("4× drops to 2× when 4× would pass 4096", () => {
  const plan = planUpscale(1500, 1000, 4, false);
  assert.equal(plan.kind, "ai");
  if (plan.kind !== "ai") return;
  assert.equal(plan.scale, 2);
  assert.equal(plan.limited, true);
  assert.equal(plan.fitEdge, 3000);
});

test("desktop 8192 keeps a true 2× of a 3198 photo", () => {
  const plan = planUpscale(3198, 3198, 2, false, DESKTOP_MAX_EDGE);
  assert.equal(plan.kind, "ai");
  if (plan.kind !== "ai") return;
  assert.equal(plan.scale, 2);
  assert.equal(plan.limited, false);
  assert.equal(plan.fitEdge, 6396);
});

test("the website still fits that 2× down to 4096", () => {
  const plan = planUpscale(3198, 3198, 2, false);
  assert.equal(plan.kind, "ai");
  if (plan.kind !== "ai") return;
  assert.equal(plan.scale, 2);
  assert.equal(plan.limited, true);
  assert.equal(plan.fitEdge, 4096);
});
test("a texture already at 4096 asks before sharpening", () => {
  const plan = planUpscale(4096, 2048, 2, false);
  assert.equal(plan.kind, "confirm");
  assert.equal(planUpscale(4096, 2048, 2, true).kind, "sharpen");
});

test("unsharp raises a soft edge", () => {
  const width = 5;
  const height = 1;
  const src = new Uint8ClampedArray(width * height * 4);
  for (let x = 0; x < width; x += 1) {
    const value = x === 2 ? 200 : 80;
    src[x * 4] = value;
    src[x * 4 + 1] = value;
    src[x * 4 + 2] = value;
    src[x * 4 + 3] = 255;
  }
  const sharp = unsharpRGBA(src, width, height, 0.9);
  const before = (src[2 * 4] ?? 0) - (src[0] ?? 0);
  const after = (sharp[2 * 4] ?? 0) - (sharp[0] ?? 0);
  assert.ok(after > before);
});
