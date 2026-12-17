import { Box3, Group, Vector3, type Object3D } from "three";
import type { PlaceMode } from "@/composer/types";

const center = new Vector3();
const size = new Vector3();

/**
 * Puts the visual center on the root origin so the gizmo sits on the scan,
 * then shifts the root so the world placement matches `place`.
 */
export function prepareRoot(source: Object3D, place: PlaceMode) {
  const root = new Group();
  const content = new Group();
  root.add(content);
  content.add(source);
  root.updateMatrixWorld(true);
  const box = new Box3().setFromObject(source);
  if (!box.isEmpty() && finiteBox(box)) {
    const pivot = box.getCenter(new Vector3());
    content.position.copy(pivot).multiplyScalar(-1);
    root.position.copy(pivot);
  }
  if (place === "center") {
    root.position.set(0, 0, 0);
  } else if (place === "ground") {
    root.position.set(0, 0, 0);
    root.updateMatrixWorld(true);
    const grounded = new Box3().setFromObject(root);
    if (!grounded.isEmpty()) root.position.y -= grounded.min.y;
  }
  root.updateMatrixWorld(true);
  return { root, importPosition: root.position.clone() };
}

export function centerRoot(root: Object3D) {
  root.updateWorldMatrix(true, true);
  const box = new Box3().setFromObject(root);
  if (box.isEmpty()) return;
  box.getCenter(center);
  root.position.sub(center);
  root.updateMatrixWorld(true);
}

export function groundRoot(root: Object3D) {
  centerRoot(root);
  root.updateWorldMatrix(true, true);
  const box = new Box3().setFromObject(root);
  if (box.isEmpty()) return;
  root.position.y -= box.min.y;
  root.updateMatrixWorld(true);
}

export function scaleRootTo(root: Object3D, meters: number) {
  if (!(meters > 0)) return;
  root.updateWorldMatrix(true, true);
  const box = new Box3().setFromObject(root);
  if (box.isEmpty()) return;
  box.getSize(size);
  const longest = Math.max(size.x, size.y, size.z);
  if (!(longest > 0)) return;
  root.scale.multiplyScalar(meters / longest);
  root.updateMatrixWorld(true);
}

export function boundsOf(root: Object3D) {
  root.updateWorldMatrix(true, true);
  return new Box3().setFromObject(root);
}

export function finiteBox(box: Box3) {
  return [box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z].every(Number.isFinite);
}
