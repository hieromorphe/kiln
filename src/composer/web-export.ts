import { Group, type Object3D } from "three";
import { decimateObject } from "@/composer/decimate-obj";
import { exportScene } from "@/composer/export-scene";
import { formatCount, UserError } from "@/composer/format";
import { countPoints, countTriangles, isMesh, isPoints, thinPoints } from "@/composer/materials";
import { compressGlb } from "@/composer/meshopt-glb";
import type { ProgressUpdate } from "@/composer/types";

export const WEB_TRIANGLES = 1_000_000;
const WEB_TEXTURE = 2048;

function nextFrame() {
  return new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
}

export async function exportWebScene(
  roots: Object3D[],
  filename: string,
  onProgress: (progress: ProgressUpdate) => void,
): Promise<{ blob: Blob; filename: string; note: string }> {
  if (roots.length === 0) throw new UserError("Nothing visible to export.");
  onProgress({
    title: "Preparing the web scene…",
    detail: "A copy is thinned. This view stays full quality.",
    progress: 0.04,
  });
  await nextFrame();

  const root = new Group();
  root.name = "KilnWeb";
  for (const source of roots) {
    const clone = source.clone(true);
    clone.visible = true;
    clone.traverse((child) => {
      child.visible = true;
    });
    root.add(clone);
  }

  try {
    root.traverse((obj) => {
      if ((!isMesh(obj) && !isPoints(obj)) || !obj.geometry) return;
      obj.geometry = obj.geometry.clone();
    });
    const before = countTriangles(root);
    const pointsBefore = countPoints(root);
    let after = before;
    if (before > WEB_TRIANGLES) {
      onProgress({
        title: "Thinning for the web…",
        detail: `${formatCount(before)} triangles → ${formatCount(WEB_TRIANGLES)} shared across the scene`,
        progress: 0.12,
      });
      await nextFrame();
      after = decimateObject(root, WEB_TRIANGLES);
    }
    let pointsAfter = pointsBefore;
    if (pointsBefore > WEB_TRIANGLES) {
      onProgress({
        title: "Thinning the point cloud…",
        detail: `${formatCount(pointsBefore)} points → ${formatCount(WEB_TRIANGLES)}`,
        progress: 0.18,
      });
      await nextFrame();
      pointsAfter = thinPoints(root, WEB_TRIANGLES).after;
    }
    const encoded = await exportScene(
      {
        roots: [root],
        filename: `${filename}-web`,
        format: "glb",
        maxTexture: WEB_TEXTURE,
        optimize: false,
        bake: false,
      },
      (progress) => {
        const ratio = progress.progress ?? 0;
        onProgress({ ...progress, progress: 0.22 + ratio * 0.55 });
      },
    );
    onProgress({
      title: "Compressing with Meshopt…",
      detail: "Geometry is packed. Textures stay images.",
      progress: 0.84,
    });
    await nextFrame();
    let blob = encoded.blob;
    let meshNote = "Meshopt compressed the geometry.";
    try {
      const packed = await compressGlb(await encoded.blob.arrayBuffer());
      if (packed.compressedViews > 0) blob = new Blob([packed.buffer], { type: "model/gltf-binary" });
      else meshNote = "Meshopt did not shrink this file, so the geometry stays uncompressed.";
    } catch {
      meshNote = "Meshopt was skipped, so the file is thinned but not compressed.";
    }
    const parts: string[] = [];
    if (before > 0) {
      parts.push(
        before > after
          ? `Thinned from ${formatCount(before)} to ${formatCount(after)} triangles.`
          : `Already under 1 million triangles (${formatCount(after)}).`,
      );
    }
    if (pointsBefore > 0) {
      parts.push(
        pointsBefore > pointsAfter
          ? `Thinned from ${formatCount(pointsBefore)} to ${formatCount(pointsAfter)} points.`
          : `Point cloud, ${formatCount(pointsAfter)} points.`,
      );
    }
    return {
      blob,
      filename: encoded.filename,
      note: `${parts.join(" ")} Textures capped at ${WEB_TEXTURE}. ${meshNote} The scene in Kiln is unchanged.`,
    };
  } finally {
    root.traverse((obj) => {
      if ((isMesh(obj) || isPoints(obj)) && obj.geometry) obj.geometry.dispose();
    });
  }
}
