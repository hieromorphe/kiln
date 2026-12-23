import {
  AmbientLight,
  AxesHelper,
  Box3,
  BoxHelper,
  Cache,
  Color,
  GridHelper,
  Group,
  Material,
  NoToneMapping,
  Object3D,
  PerspectiveCamera,
  Raycaster,
  Scene,
  Quaternion,
  SRGBColorSpace,
  Vector2,
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { OFFSET_WARN, formatCount, round3 } from "@/composer/format";
import {
  countPoints,
  countTriangles,
  createRefCounts,
  estimateBytes,
  isMesh,
  isPoints,
  recomputeNormals,
  releaseObject,
  retainObject,
  setDoubleSide,
  syncPointPixels,
} from "@/composer/materials";
import { centerRoot, finiteBox, groundRoot, scaleRootTo } from "@/composer/transform";
import { clearRebaseAnchor } from "@/composer/rebase";
import { trimEmptySurfaces, type TrimStats } from "@/composer/trim";
import type { Mode, PreparedModel, ProgressUpdate, Snapshot, TransformMode, TRS } from "@/composer/types";
import type { ScenePiece } from "@/composer/scene-store";
import { composeLayout, type Measured } from "@/composer/compose";
import { replaceMeshesWithPoints } from "@/composer/point-cloud";
import type { EnhanceOptions, EnhanceResult } from "@/composer/upscale-image";

type ModelRecord = PreparedModel & {
  id: string;
  bucket: Mode;
  userVisible: boolean;
  locked: boolean;
};

const DEG = Math.PI / 180;

export class StudioEngine {
  private scene = new Scene();
  private composerRoot = new Object3D();
  private exporterRoot = new Object3D();
  private camera = new PerspectiveCamera(45, 1, 0.05, 5000);
  private axesScene = new Scene();
  private axesCam = new PerspectiveCamera(50, 1, 0.1, 10);
  private axes = new AxesHelper(1.05);
  private renderer: WebGLRenderer | null = null;
  private orbit: OrbitControls | null = null;
  private transform: TransformControls | null = null;
  private grid: GridHelper | null = null;
  private selection: BoxHelper | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private models: ModelRecord[] = [];
  private counts = createRefCounts();
  private mode: Mode = "composer";
  private selectedId: string | null = null;
  private clipCenter = new Vector3(0, 0.4, 0);
  private clipRadius = 12;
  /** Longest edge of the visible scene. Zoom-out stops at twice this. */
  private sceneSpan = 1;
  private spanSize = new Vector3();
  private sceneBounds = new Box3();
  private offset = new Vector3();
  private spinQuat = new Quaternion();
  private spinAxis = new Vector3();
  private panDelta = new Vector3();
  private camRight = new Vector3();
  private camUp = new Vector3();
  private viewing = false;
  private pointRatio = -1;
  private bounds = new Map<string, Box3>();
  private boundsDirty = true;
  private viewDirty = true;
  private looping = false;
  private aim = new Vector3();
  private zoomPointers = new Map<number, { x: number; y: number }>();
  private pinchDistance = 0;
  private gestureDirty = false;
  private gestureReady = false;
  private gestureSpan = 0;
  private gestureMidX = 0;
  private gestureMidY = 0;
  private zoomPending = 0;
  private transformMode: TransformMode = "translate";
  private scaling = false;
  private scaleDragStart = new Vector3(1, 1, 1);
  private listener: ((snapshot: Snapshot) => void) | null = null;
  private gridVisible = true;
  private axesVisible = true;
  private isolate = false;
  private dpr = 1.5;
  private interacting = false;
  private settleTimer = 0;
  private composeStep = 0;
  private doubleSide = true;
  private gridSpan = 0;
  private contextLost = false;
  private unsupported = false;
  private dragStamp = 0;
  private downX = 0;
  private downY = 0;
  private emitScheduled = false;
  private disposed = false;
  private raycaster = new Raycaster();
  private ndc = new Vector2();
  private onLost: ((event: Event) => void) | null = null;
  private onRestored: (() => void) | null = null;
  private onVisible: (() => void) | null = null;

  constructor() {
    this.scene.background = new Color(0x1b2028);
    this.composerRoot.name = "Composer";
    this.exporterRoot.name = "Exporter";
    this.scene.add(this.composerRoot, this.exporterRoot);
    this.camera.position.set(3.2, 2.1, 4.2);
    const ambient = new AmbientLight(0xffffff, Math.PI);
    this.scene.add(ambient);
    this.axesScene.add(this.axes);
    this.rebuildGrid(12);
    this.selection = new BoxHelper(new Object3D(), 0xe08a45);
    const material = this.selection.material;
    if (material instanceof Material) {
      material.depthTest = false;
      material.transparent = true;
    }
    this.selection.visible = false;
    this.selection.renderOrder = 999;
    this.scene.add(this.selection);
  }

  setListener(listener: (snapshot: Snapshot) => void) {
    this.listener = listener;
    this.emit();
  }

  mount(canvas: HTMLCanvasElement) {
    if (this.disposed) return;
    this.unmountRenderer();
    this.canvas = canvas;
    const phone = typeof window !== "undefined" && window.kiln?.phone === true;
    const antialias = !phone;
    let gl: WebGLRenderingContext | WebGL2RenderingContext | null = null;
    try {
      gl =
        canvas.getContext("webgl2", {
          antialias,
          alpha: true,
          premultipliedAlpha: false,
          powerPreference: "high-performance",
          failIfMajorPerformanceCaveat: false,
        }) ||
        canvas.getContext("webgl", {
          antialias,
          alpha: true,
          premultipliedAlpha: false,
          powerPreference: "high-performance",
          failIfMajorPerformanceCaveat: false,
        });
    } catch {
      gl = null;
    }
    if (!gl) {
      this.unsupported = true;
      this.emit();
      return;
    }
    try {
      this.renderer = new WebGLRenderer({
        canvas,
        context: gl,
        antialias,
        alpha: true,
        premultipliedAlpha: false,
        powerPreference: "high-performance",
      });
    } catch {
      this.unsupported = true;
      this.emit();
      return;
    }
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = NoToneMapping;
    this.renderer.toneMappingExposure = 1;
    this.renderer.setClearColor(0x1b2028, 1);
    this.scene.environment = null;
    this.scene.environmentIntensity = 0;
    this.orbit = new OrbitControls(this.camera, canvas);
    this.orbit.enableDamping = true;
    this.orbit.dampingFactor = 0.08;
    this.orbit.screenSpacePanning = true;
    this.orbit.zoomToCursor = false;
    this.orbit.enableZoom = false;
    this.orbit.minDistance = 1e-6;
    this.orbit.maxDistance = 1e9;
    this.orbit.maxPolarAngle = Math.PI;
    this.orbit.target.set(0, 0.4, 0);
    canvas.addEventListener("pointermove", this.onTouchMoveCapture, { capture: true });
    this.transform = new TransformControls(this.camera, canvas);
    this.transform.setSize(0.85);
    this.transform.setMode(this.transformMode);
    this.transform.setSpace(this.transformMode === "translate" ? "world" : "local");
    this.scene.add(this.transform.getHelper());
    this.transform.addEventListener("dragging-changed", (event) => {
      const dragging = Boolean(event.value);
      if (this.orbit) this.orbit.enabled = !dragging;
      this.dragStamp = performance.now();
      this.scaling = dragging && this.transformMode === "scale";
      if (this.scaling && this.transform?.object) this.scaleDragStart.copy(this.transform.object.scale);
    });
    this.transform.addEventListener("objectChange", () => {
      if (this.scaling && this.transform?.object) this.keepScaleUniform(this.transform.object);
      this.boundsDirty = true;
      this.emitSoon();
    });
    this.onLost = (event) => {
      event.preventDefault();
      this.contextLost = true;
      this.emit();
    };
    this.onRestored = () => {
      this.contextLost = false;
      this.emit();
    };
    canvas.addEventListener("webglcontextlost", this.onLost);
    canvas.addEventListener("webglcontextrestored", this.onRestored);
    canvas.addEventListener("pointerdown", this.onPointerDown);
    canvas.addEventListener("pointermove", this.onPointerMove);
    canvas.addEventListener("pointerup", this.onPointerUp);
    canvas.addEventListener("pointercancel", this.onPointerCancel);
    canvas.addEventListener("wheel", this.onWheel, { capture: true, passive: false });
    window.addEventListener("pointerup", this.onWindowPointerEnd);
    window.addEventListener("pointercancel", this.onWindowPointerEnd);
    this.onVisible = () => {
      if (typeof document !== "undefined" && document.hidden) {
        this.sleep();
        return;
      }
      this.viewDirty = true;
      this.wake();
    };
    document.addEventListener("visibilitychange", this.onVisible);
    this.wake();
    this.resize();
    this.syncGizmo();
    this.emit();
  }

  unmountRenderer() {
    if (this.canvas && this.onLost) canvasOff(this.canvas, this.onLost, this.onRestored, this.onPointerDown, this.onPointerMove, this.onPointerUp, this.onPointerCancel, this.onWheel);
    window.removeEventListener("pointerup", this.onWindowPointerEnd);
    window.removeEventListener("pointercancel", this.onWindowPointerEnd);
    this.canvas?.removeEventListener("pointermove", this.onTouchMoveCapture, { capture: true });
    if (this.onVisible) document.removeEventListener("visibilitychange", this.onVisible);
    this.onVisible = null;
    this.onLost = null;
    this.onRestored = null;
    this.looping = false;
    if (this.settleTimer) window.clearTimeout(this.settleTimer);
    this.settleTimer = 0;
    this.renderer?.setAnimationLoop(null);
    if (this.transform) {
      this.transform.detach();
      this.scene.remove(this.transform.getHelper());
      this.transform.dispose();
    }
    this.orbit?.dispose();
    this.renderer?.dispose();
    this.transform = null;
    this.orbit = null;
    this.renderer = null;
    this.canvas = null;
  }

  dispose() {
    this.disposed = true;
    for (const model of [...this.models]) this.detach(model);
    this.models = [];
    clearRebaseAnchor();
    this.unmountRenderer();
    const env = this.scene.environment;
    if (env) env.dispose();
    this.scene.environment = null;
    if (this.grid) disposeGrid(this.grid);
    this.selection?.geometry.dispose();
    const selectionMaterial = this.selection?.material;
    if (selectionMaterial instanceof Material) selectionMaterial.dispose();
  }

  resize() {
    if (!this.renderer || !this.canvas) return;
    const parent = this.canvas.parentElement;
    const width = Math.max(1, parent?.clientWidth ?? this.canvas.clientWidth);
    const height = Math.max(1, parent?.clientHeight ?? this.canvas.clientHeight);
    this.renderer.setPixelRatio(this.pixelRatio());
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.poke();
  }

  setMode(mode: Mode) {
    if (this.mode === mode) return;
    this.mode = mode;
    this.selectedId = null;
    this.composerRoot.visible = mode === "composer";
    this.exporterRoot.visible = mode === "exporter";
    this.applyVisibility();
    this.syncGizmo();
    this.frame(null);
    this.emit();
  }

  setGrid(visible: boolean) {
    this.gridVisible = visible;
    if (this.grid) this.grid.visible = visible;
    this.poke();
  }

  setAxes(visible: boolean) {
    this.axesVisible = visible;
    this.poke();
  }

  setDpr(dpr: number) {
    this.dpr = dpr;
    this.resize();
  }

  setIsolate(isolate: boolean) {
    this.isolate = isolate;
    this.applyVisibility();
    this.syncGizmo();
    this.emit();
  }

  setViewing(viewing: boolean) {
    this.viewing = viewing;
    if (this.orbit) this.orbit.enabled = true;
    this.releaseDrag();
    this.refreshSceneSpan();
    if (viewing && this.orbit) {
      this.orbit.target.copy(this.clipCenter);
      const offset = this.offset.copy(this.camera.position).sub(this.clipCenter);
      const limit = this.zoomOutLimit();
      if (offset.lengthSq() < 1e-8) offset.set(0.7, 0.45, 1);
      offset.setLength(Math.min(Math.max(offset.length(), Math.max(this.sceneSpan * 0.05, 1e-3)), limit));
      this.camera.position.copy(this.clipCenter).add(offset);
      this.camera.lookAt(this.clipCenter);
    }
    this.clampToScene();
    this.syncGizmo();
    this.resize();
    this.poke();
  }

  setSnap(move: number | null, rotateDegrees: number | null) {
    if (!this.transform) return;
    this.transform.translationSnap = move;
    this.transform.rotationSnap = rotateDegrees == null ? null : rotateDegrees * DEG;
  }

  setTransformMode(mode: TransformMode) {
    this.transformMode = mode;
    this.transform?.setMode(mode);
    this.transform?.setSpace(mode === "translate" ? "world" : "local");
    this.emit();
  }

  setDoubleSide(enabled: boolean) {
    this.doubleSide = enabled;
    for (const model of this.models) setDoubleSide(model.object, enabled);
  }

  addModel(model: PreparedModel, bucket: Mode, options?: { select?: boolean; frame?: boolean; visible?: boolean; locked?: boolean }) {
    const record: ModelRecord = {
      ...model,
      id: crypto.randomUUID(),
      bucket,
      userVisible: options?.visible !== false,
      locked: options?.locked === true,
    };
    this.rootFor(bucket).add(record.object);
    retainObject(record.object, this.counts);
    setDoubleSide(record.object, this.doubleSide);
    this.models.push(record);
    this.pointRatio = -1;
    if (options?.select !== false) this.selectedId = record.id;
    this.applyVisibility();
    this.syncGizmo();
    if (options?.frame !== false) this.frame(record.id);
    else this.emit();
    return record.id;
  }

  clearBucket(bucket: Mode) {
    for (const model of this.models.filter((item) => item.bucket === bucket)) this.detach(model);
    this.models = this.models.filter((item) => item.bucket !== bucket);
    if (this.models.length === 0) clearRebaseAnchor();
    if (this.mode === bucket) this.selectedId = null;
    this.renderer?.renderLists.dispose();
    Cache.clear();
    this.syncGizmo();
    this.poke();
    this.emit();
  }

  /** Drop the current model before a replacement file is read, so both are not in memory at once. */
  releaseCurrent() {
    this.clearBucket(this.mode);
  }

  remove(id: string) {
    const model = this.find(id);
    if (!model) return;
    this.detach(model);
    this.models = this.models.filter((item) => item.id !== id);
    if (this.models.length === 0) clearRebaseAnchor();
    if (this.selectedId === id) this.selectedId = null;
    this.syncGizmo();
    this.emit();
  }

  rename(id: string, name: string) {
    const model = this.find(id);
    if (!model) return;
    model.name = name;
    model.object.name = name;
    this.emit();
  }

  setVisible(id: string, visible: boolean) {
    const model = this.find(id);
    if (!model) return;
    model.userVisible = visible;
    this.applyVisibility();
    this.syncGizmo();
    this.emit();
  }

  setLocked(id: string, locked: boolean) {
    const model = this.find(id);
    if (!model) return;
    model.locked = locked;
    this.syncGizmo();
    this.emit();
  }

  setAllVisible(visible: boolean) {
    for (const model of this.activeModels()) model.userVisible = visible;
    this.applyVisibility();
    this.syncGizmo();
    this.emit();
  }

  select(id: string | null) {
    this.selectedId = id;
    this.syncGizmo();
    const model = id ? this.find(id) : null;
    this.layoutGrid(model?.object ?? null);
    this.emit();
  }

  duplicate(id: string) {
    const model = this.find(id);
    if (!model) return null;
    const clone = model.object.clone(true);
    const box = new Box3().setFromObject(model.object);
    const span = box.getSize(new Vector3());
    clone.position.x += Math.max(span.x * 0.25, 0.25);
    clone.name = `${model.name} copy`;
    const copy: PreparedModel = {
      ...model,
      name: `${model.name} copy`,
      object: clone as ModelRecord["object"],
      importPosition: clone.position.clone(),
      warnings: [...model.warnings],
      fileNames: [...model.fileNames],
    };
    return this.addModel(copy, model.bucket);
  }

  resetTransform(id: string) {
    const model = this.find(id);
    if (!model || model.locked) return;
    model.object.position.copy(model.importPosition);
    model.object.rotation.set(0, 0, 0);
    model.object.scale.set(1, 1, 1);
    this.emit();
  }

  center(id: string) {
    const model = this.find(id);
    if (!model || model.locked) return;
    centerRoot(model.object);
    this.layoutGrid(model.object);
    this.emit();
  }

  ground(id: string) {
    const model = this.find(id);
    if (!model || model.locked) return;
    groundRoot(model.object);
    this.layoutGrid(model.object);
    this.emit();
  }

  scaleTo(id: string, meters: number) {
    const model = this.find(id);
    if (!model || model.locked) return;
    scaleRootTo(model.object, meters);
    this.emit();
  }

  longestSide(id: string): number {
    const model = this.find(id);
    if (!model) return 0;
    model.object.updateWorldMatrix(true, true);
    const box = new Box3().setFromObject(model.object);
    if (box.isEmpty() || !finiteBox(box)) return 0;
    const size = new Vector3();
    box.getSize(size);
    return Math.max(size.x, size.y, size.z);
  }

  fixNormals(id: string) {
    const model = this.find(id);
    if (!model) return;
    recomputeNormals(model.object);
  }

  async trimEmpty(id: string, onProgress?: (progress: ProgressUpdate) => void, signal?: AbortSignal): Promise<TrimStats> {
    const empty: TrimStats = { removed: 0, kept: 0, cutout: false, skipped: false };
    const model = this.find(id);
    if (!model) return empty;
    try {
      this.uniquifyGeometries(model.object);
      const stats = await trimEmptySurfaces(model.object, { force: true, onProgress, signal });
      model.triangles = countTriangles(model.object);
      if (stats.removed > 0) {
        const note = `Removed ${formatCount(stats.removed)} triangles on empty texture padding.`;
        if (!model.warnings.includes(note)) model.warnings = [...model.warnings, note];
        this.syncGizmo();
        const fraction = stats.removed / Math.max(1, stats.removed + stats.kept);
        if (fraction > 0.08) this.frame(id);
        else {
          this.layoutGrid(model.object);
          this.emit();
        }
      }
      return stats;
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") throw err;
      return empty;
    }
  }

  async convertToPointCloud(
    id: string,
    onProgress?: (progress: ProgressUpdate) => void,
    signal?: AbortSignal,
  ): Promise<{ status: "ok" | "locked" | "already" | "empty"; points: number; source: number; textured: boolean }> {
    const model = this.find(id);
    const empty = { status: "empty" as const, points: 0, source: 0, textured: false };
    if (!model) return empty;
    if (model.locked) return { status: "locked", points: countPoints(model.object), source: countPoints(model.object), textured: false };
    if (countTriangles(model.object) <= 0) {
      const points = countPoints(model.object);
      return { status: points > 0 ? "already" : "empty", points, source: points, textured: false };
    }
    this.uniquifyGeometries(model.object);
    const swap = await replaceMeshesWithPoints(model.object, undefined, onProgress, signal);
    if (swap.created.length === 0) return empty;
    if (swap.detached.length > 0) {
      const trash = new Group();
      for (const mesh of swap.detached) trash.add(mesh);
      releaseObject(trash, this.counts);
    }
    for (const cloud of swap.created) retainObject(cloud, this.counts);
    this.pointRatio = -1;
    model.triangles = countTriangles(model.object);
    model.bytes = estimateBytes(model.object);
    const note = swap.textured
      ? `Point cloud, ${formatCount(swap.points)} points. The photo is now the point color.`
      : `Point cloud, ${formatCount(swap.points)} points.`;
    if (!model.warnings.includes(note)) model.warnings = [...model.warnings, note];
    this.syncGizmo();
    this.layoutGrid(model.object);
    this.emit();
    return { status: "ok", points: swap.points, source: swap.source, textured: swap.textured };
  }

  async enhanceTexture(id: string, options: EnhanceOptions): Promise<EnhanceResult> {
    const model = this.find(id);
    if (!model) return { status: "empty", message: "Select a model first." };
    const { enhanceModelTextures } = await import("@/composer/upscale");
    const result = await enhanceModelTextures(
      model.object,
      this.models.map((item) => item.object),
      options,
    );
    if (result.status === "ok") {
      model.bytes = estimateBytes(model.object);
      this.emit();
    }
    return result;
  }

  setPosition(id: string, x: number, y: number, z: number) {
    const model = this.find(id);
    if (!model || model.locked) return;
    if (![x, y, z].every(Number.isFinite)) return;
    model.object.position.set(x, y, z);
    this.emit();
  }

  setRotation(id: string, x: number, y: number, z: number) {
    const model = this.find(id);
    if (!model || model.locked) return;
    if (![x, y, z].every(Number.isFinite)) return;
    model.object.rotation.set(x * DEG, y * DEG, z * DEG);
    this.emit();
  }

  setScale(id: string, x: number, y: number, z: number) {
    const model = this.find(id);
    if (!model || model.locked) return;
    if (![x, y, z].every((value) => Number.isFinite(value) && value !== 0)) return;
    model.object.scale.set(x, y, z);
    this.emit();
  }

  /** Arranges unlocked visible models. Returns the arrangement name, or null when there is nothing to place. */
  composeNext(): string | null {
    const models = this.activeModels().filter((model) => model.userVisible && !model.locked);
    if (models.length < 2) return null;
    const measured: Measured[] = [];
    for (const model of models) {
      const piece = this.measurePiece(model);
      if (piece) measured.push(piece);
    }
    if (measured.length < 2) return null;
    const layout = composeLayout(measured, this.composeStep);
    this.composeStep += 1;
    for (const pose of layout.poses) {
      const model = this.find(pose.id);
      if (!model || model.locked) continue;
      model.object.position.set(pose.x, pose.y, pose.z);
      model.object.updateMatrixWorld(true);
    }
    this.frame(null);
    return layout.name;
  }

  private measurePiece(model: ModelRecord): Measured | null {
    const object = model.object;
    object.updateWorldMatrix(true, true);
    const box = new Box3().setFromObject(object);
    if (box.isEmpty() || !finiteBox(box)) return null;
    const size = box.getSize(new Vector3());
    if (!(size.x > 0) || !(size.y > 0) || !(size.z > 0)) return null;
    return {
      id: model.id,
      w: size.x,
      h: size.y,
      d: size.z,
      x: object.position.x,
      y: object.position.y,
      z: object.position.z,
      bulk: size.x * size.y * size.z,
    };
  }

  private keepScaleUniform(object: Object3D) {
    const start = this.scaleDragStart;
    const scale = object.scale;
    let factor = 1;
    let moved = 0;
    for (const axis of [0, 1, 2] as const) {
      const from = start.getComponent(axis);
      const to = scale.getComponent(axis);
      if (!from || !to || !Number.isFinite(to / from)) continue;
      const ratio = to / from;
      const delta = Math.abs(ratio - 1);
      if (delta >= moved) {
        moved = delta;
        factor = ratio;
      }
    }
    if (!(Math.abs(factor) > 1e-4)) return;
    scale.set(start.x * factor, start.y * factor, start.z * factor);
  }

  frame(id: string | null) {
    if (!this.orbit) return;
    const box = new Box3();
    if (id) {
      const model = this.find(id);
      if (!model) return;
      box.setFromObject(model.object);
    } else {
      for (const model of this.activeModels()) {
        if (!model.userVisible) continue;
        box.union(new Box3().setFromObject(model.object));
      }
    }
    if (box.isEmpty() || !finiteBox(box)) {
      this.resetView();
      return;
    }
    const center = box.getCenter(new Vector3());
    const radius = Math.max(box.getSize(new Vector3()).length() * 0.5, 0.25);
    const dist = (radius / Math.sin((this.camera.fov * DEG) / 2)) * 1.08;
    if (!Number.isFinite(center.x) || !Number.isFinite(center.y) || !Number.isFinite(center.z) || !Number.isFinite(dist)) {
      this.resetView();
      return;
    }
    this.clipCenter.copy(center);
    this.clipRadius = radius;
    this.camera.position.copy(center).add(new Vector3(0.85, 0.55, 1).normalize().multiplyScalar(dist));
    this.camera.up.set(0, 1, 0);
    this.camera.near = Math.max(dist * 0.05, 1e-5);
    this.camera.far = Math.max(dist + radius * 8, 50);
    this.camera.updateProjectionMatrix();
    this.orbit.target.copy(center);
    this.orbit.update();
    this.fitClip();
    const focus = id ? this.find(id)?.object : this.find(this.selectedId ?? "")?.object;
    this.layoutGrid(focus ?? null);
    this.emit();
  }

  exportRoots(ids?: string[]) {
    return this.activeModels()
      .filter((model) => model.userVisible && (!ids || ids.includes(model.id)))
      .map((model) => model.object);
  }

  capturePng(): Blob {
    if (!this.renderer) throw new Error("The view isn’t ready to capture.");
    const helper = this.transform?.getHelper();
    const showHelper = helper?.visible ?? false;
    const showSelection = this.selection?.visible ?? false;
    const background = this.scene.background;
    if (helper) helper.visible = false;
    if (this.selection) this.selection.visible = false;
    this.scene.background = null;
    this.renderer.setClearColor(0x000000, 0);
    try {
      this.renderer.render(this.scene, this.camera);
      return pngBlob(this.renderer.domElement.toDataURL("image/png"));
    } finally {
      this.scene.background = background;
      this.renderer.setClearColor(0x1b2028, 1);
      if (helper) helper.visible = showHelper;
      if (this.selection) this.selection.visible = showSelection;
      this.poke();
      this.drawFrame();
    }
  }

  pieces(): ScenePiece[] {
    return this.activeModels().map((model) => ({
      name: model.name,
      folder: model.folder,
      fileNames: [...model.fileNames],
      visible: model.userVisible,
      locked: model.locked,
      warnings: [...model.warnings],
      swatch: model.swatch,
      triangles: model.triangles,
      bytes: model.bytes,
      importPosition: [model.importPosition.x, model.importPosition.y, model.importPosition.z],
      object: model.object,
    }));
  }

  replaceScene(models: Array<PreparedModel & { visible: boolean; locked: boolean }>, bucket: Mode) {
    if (this.mode !== bucket) {
      this.mode = bucket;
      this.composerRoot.visible = bucket === "composer";
      this.exporterRoot.visible = bucket === "exporter";
    }
    this.clearBucket(bucket);
    let last = "";
    for (const model of models) {
      last = this.addModel(model, bucket, {
        select: false,
        frame: false,
        visible: model.visible,
        locked: model.locked,
      });
    }
    if (last) this.select(last);
    this.frame(null);
  }

  private find(id: string | null) {
    if (!id) return undefined;
    return this.models.find((model) => model.id === id);
  }

  private activeModels() {
    return this.models.filter((model) => model.bucket === this.mode);
  }

  private rootFor(bucket: Mode) {
    return bucket === "composer" ? this.composerRoot : this.exporterRoot;
  }

  private detach(model: ModelRecord) {
    model.object.parent?.remove(model.object);
    releaseObject(model.object, this.counts);
    this.renderer?.renderLists.dispose();
    this.pointRatio = -1;
  }

  private applyVisibility() {
    const solo = this.isolate && this.selectedId;
    for (const model of this.models) {
      const inMode = model.bucket === this.mode;
      const hiddenBySolo = Boolean(solo && model.id !== this.selectedId);
      model.object.visible = inMode && model.userVisible && !hiddenBySolo;
    }
  }

  private syncGizmo() {
    const model = this.find(this.selectedId);
    const helper = this.selection;
    if (helper) {
      if (model && model.bucket === this.mode && model.object.visible) {
        helper.setFromObject(model.object);
        helper.visible = true;
      } else {
        helper.visible = false;
      }
    }
    if (!this.transform) return;
    this.transform.enabled = true;
    if (model && model.bucket === this.mode && !model.locked && model.userVisible) this.transform.attach(model.object);
    else this.transform.detach();
  }

  private uniquifyGeometries(root: Object3D) {
    root.traverse((obj) => {
      if ((!isMesh(obj) && !isPoints(obj)) || !obj.geometry) return;
      const users = this.counts.geometry.get(obj.geometry.uuid) ?? 1;
      if (users <= 1) return;
      this.counts.geometry.set(obj.geometry.uuid, users - 1);
      obj.geometry = obj.geometry.clone();
      this.counts.geometry.set(obj.geometry.uuid, (this.counts.geometry.get(obj.geometry.uuid) ?? 0) + 1);
    });
  }

  private resetView() {
    if (!this.orbit) return;
    this.orbit.target.set(0, 0.4, 0);
    this.camera.position.set(3.2, 2.1, 4.2);
    this.camera.up.set(0, 1, 0);
    this.clipCenter.set(0, 0.4, 0);
    this.clipRadius = 8;
    this.camera.near = 0.05;
    this.camera.far = 200;
    this.camera.lookAt(this.orbit.target);
    this.camera.updateProjectionMatrix();
    this.orbit.update();
    this.layoutGrid(null);
    this.emit();
  }

  private layoutGrid(target: Object3D | null) {
    if (!this.grid) return;
    if (!target) {
      this.grid.position.set(0, 0, 0);
      return;
    }
    const box = new Box3().setFromObject(target);
    if (box.isEmpty() || !finiteBox(box)) {
      this.grid.position.set(0, 0, 0);
      return;
    }
    const center = box.getCenter(new Vector3());
    const size = box.getSize(new Vector3());
    const span = Math.max(size.x, size.z, 1) * 4;
    if (!Number.isFinite(center.x) || !Number.isFinite(span)) {
      this.grid.position.set(0, 0, 0);
      return;
    }
    this.grid.position.set(center.x, box.min.y, center.z);
    if (this.gridSpan <= 0 || Math.abs(Math.log(this.gridSpan / span)) > 0.45) this.rebuildGrid(span);
    this.grid.position.set(center.x, box.min.y, center.z);
  }

  private rebuildGrid(span: number) {
    const size = Math.min(Math.max(span, 2), 20_000);
    if (!Number.isFinite(size)) return;
    if (this.grid) {
      this.scene.remove(this.grid);
      disposeGrid(this.grid);
    }
    this.grid = new GridHelper(size, 20, 0x6d7c90, 0x323a48);
    this.grid.visible = this.gridVisible;
    this.scene.add(this.grid);
    this.gridSpan = size;
  }

  private poke() {
    this.viewDirty = true;
    if (typeof document !== "undefined" && document.hidden) return;
    this.wake();
  }

  private wake() {
    if (this.disposed || !this.renderer || this.looping) return;
    if (typeof document !== "undefined" && document.hidden) return;
    this.looping = true;
    this.renderer.setAnimationLoop(() => this.frameTick());
  }

  private sleep() {
    if (!this.looping) return;
    this.looping = false;
    this.renderer?.setAnimationLoop(null);
  }

  private frameTick() {
    if (!this.renderer || this.disposed || this.contextLost) return;
    if (typeof document !== "undefined" && document.hidden) return;
    try {
      this.bindZoomLimit();
      const gestured = this.applyPendingGesture();
      const zoomed = this.applyZoom();
      const touching = this.zoomPointers.size > 0;
      const moved = touching ? false : Boolean(this.orbit?.update());
      this.clampToScene();
      const dragging = Boolean(this.transform?.dragging);
      if (zoomed || moved || dragging || gestured) this.noteInteraction();
      if (!this.viewDirty && !zoomed && !moved && !dragging && !gestured) return;
      this.drawFrame();
      if (!moved && !zoomed && !dragging && !gestured) this.viewDirty = false;
    } catch {
      this.recoverCamera();
      this.viewDirty = true;
    }
  }

  private drawFrame() {
    if (!this.renderer) return;
    this.recoverCamera();
    this.fitClip();
    if (this.selection?.visible && this.transform?.dragging) this.selection.update();
    const canvas = this.renderer.domElement;
    const width = Math.max(1, canvas.clientWidth);
    const height = Math.max(1, canvas.clientHeight);
    // setViewport is in CSS pixels; the renderer multiplies by pixel ratio.
    this.renderer.setViewport(0, 0, width, height);
    this.renderer.setScissorTest(false);
    const ratio = this.renderer.getPixelRatio();
    if (ratio !== this.pointRatio) {
      this.pointRatio = ratio;
      syncPointPixels(this.scene, ratio);
    }
    this.renderer.render(this.scene, this.camera);
    if (this.axesVisible && !this.interacting) {
      const size = 84;
      const margin = 16;
      this.axesCam.position.set(0, 0, 2.6).applyQuaternion(this.camera.quaternion);
      this.axesCam.quaternion.copy(this.camera.quaternion);
      // A second render() would run the tone-mapping pass, which clears the
      // canvas and replaces the scene. Draw the axes straight into the corner.
      const tone = this.renderer.toneMapping;
      this.renderer.toneMapping = NoToneMapping;
      this.renderer.autoClear = false;
      this.renderer.setViewport(Math.max(0, width - size - margin), margin, size, size);
      this.renderer.clearDepth();
      this.renderer.render(this.axesScene, this.axesCam);
      this.renderer.autoClear = true;
      this.renderer.toneMapping = tone;
      this.renderer.setViewport(0, 0, width, height);
    }
  }

  private pixelRatio() {
    const full = this.viewing && typeof window !== "undefined" && window.kiln?.phone ? Math.min(1, this.dpr) : this.dpr;
    return this.interacting ? Math.min(1, full) : full;
  }

  private noteInteraction() {
    if (!this.interacting) {
      this.interacting = true;
      this.applyPixelRatio();
    }
    if (this.settleTimer) window.clearTimeout(this.settleTimer);
    this.settleTimer = window.setTimeout(() => {
      this.settleTimer = 0;
      this.interacting = false;
      this.applyPixelRatio();
      this.viewDirty = true;
    }, 160);
  }

  private applyPixelRatio() {
    if (!this.renderer || !this.canvas) return;
    const ratio = this.pixelRatio();
    if (this.renderer.getPixelRatio() === ratio) return;
    const parent = this.canvas.parentElement;
    const width = Math.max(1, parent?.clientWidth ?? this.canvas.clientWidth);
    const height = Math.max(1, parent?.clientHeight ?? this.canvas.clientHeight);
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(width, height, false);
  }

  private fitClip() {
    const orbit = this.orbit;
    if (!orbit) return;
    const dist = Math.max(this.camera.position.distanceTo(orbit.target), 1e-6);
    const near = Math.max(dist * 0.02, 1e-8);
    const reach = this.camera.position.distanceTo(this.clipCenter) + this.clipRadius;
    let far = Math.max(reach * 3, dist * 40, near * 20);
    if (far / near > 50_000) far = near * 50_000;
    if (!(far > near)) far = near * 20;
    if (Math.abs(this.camera.near - near) < near * 0.05 && Math.abs(this.camera.far - far) < far * 0.05) return;
    this.camera.near = near;
    this.camera.far = far;
    this.camera.updateProjectionMatrix();
  }

  private recoverCamera() {
    const q = this.camera.quaternion;
    const p = this.camera.position;
    const ok =
      [q.x, q.y, q.z, q.w, p.x, p.y, p.z, this.camera.near, this.camera.far].every(Number.isFinite) &&
      this.camera.near > 0 &&
      this.camera.near < this.camera.far;
    if (ok) return;
    this.camera.position.set(3.2, 2.1, 4.2);
    this.camera.up.set(0, 1, 0);
    this.camera.quaternion.set(0, 0, 0, 1);
    this.camera.near = 0.05;
    this.camera.far = 200;
    this.camera.lookAt(0, 0.4, 0);
    this.camera.updateProjectionMatrix();
    this.zoomPending = 0;
    if (this.orbit) {
      this.orbit.target.set(0, 0.4, 0);
      this.orbit.update();
    }
  }

  private onWheel = (event: WheelEvent) => {
    if (!this.orbit?.enabled) return;
    event.preventDefault();
    let delta = event.deltaY;
    if (event.deltaMode === 1) delta *= 16;
    else if (event.deltaMode === 2) delta *= 400;
    if (delta === 0) return;
    const notches = Math.max(-2, Math.min(2, -delta / 100));
    this.zoomPending = Math.max(-6, Math.min(6, this.zoomPending + notches));
    this.wake();
  };

  private onPointerDown = (event: PointerEvent) => {
    this.downX = event.clientX;
    this.downY = event.clientY;
    this.zoomPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    this.pinchDistance = this.pointerSpan();
    if (this.zoomPointers.size >= 2) {
      this.releaseDrag();
      this.gestureReady = false;
    }
    this.wake();
  };

  private onTouchMoveCapture = (event: PointerEvent) => {
    if (event.pointerType !== "touch") return;
    if (this.transform?.dragging) return;
    event.stopImmediatePropagation();
    const previous = this.zoomPointers.get(event.pointerId);
    if (!previous) return;
    this.zoomPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (this.zoomPointers.size >= 2) this.gestureDirty = true;
    else this.rotateAroundScene(previous, event.clientX, event.clientY);
    this.viewDirty = true;
    this.wake();
  };

  private onPointerMove = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    if (!this.zoomPointers.has(event.pointerId)) return;
    this.zoomPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (!this.orbit?.enabled || this.zoomPointers.size < 2) return;
    this.pinchFromPointers();
  };

  private onPointerUp = (event: PointerEvent) => {
    const tracked = this.zoomPointers.has(event.pointerId);
    this.endGesture(event.pointerId);
    if (!tracked || !this.canvas || event.button !== 0) return;
    if (performance.now() - this.dragStamp < 280) return;
    const dx = event.clientX - this.downX;
    const dy = event.clientY - this.downY;
    if (dx * dx + dy * dy > 16) return;
    const rect = this.canvas.getBoundingClientRect();
    this.ndc.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.ndc.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.ndc, this.camera);
    let best: { id: string; dist: number } | null = null;
    const hit = new Vector3();
    for (const model of this.activeModels()) {
      if (!model.object.visible) continue;
      const box = new Box3().setFromObject(model.object);
      const point = this.raycaster.ray.intersectBox(box, hit);
      if (!point) continue;
      const dist = this.camera.position.distanceTo(point);
      if (!best || dist < best.dist) best = { id: model.id, dist };
    }
    this.select(best?.id ?? null);
  };

  private applyZoom(): boolean {
    const orbit = this.orbit;
    if (!orbit?.enabled) {
      const had = this.zoomPending !== 0;
      this.zoomPending = 0;
      return had;
    }
    if (this.zoomPending === 0) return false;
    const damping = orbit.dampingFactor || 0.08;
    const step = this.zoomPending * damping;
    if (Math.abs(step) < 1e-4) {
      this.zoomPending = 0;
      return false;
    }
    this.flyZoom(step > 0 ? 1 : -1, Math.abs(step));
    this.zoomPending *= 1 - damping;
    if (Math.abs(this.zoomPending) < 1e-3) this.zoomPending = 0;
    return true;
  }

  private flyZoom(direction: 1 | -1, notches: number) {
    const orbit = this.orbit;
    if (!orbit || !orbit.enabled || !(notches > 0)) return;
    this.refreshSceneSpan();
    const factor = direction > 0 ? Math.max(0.04, 1 - 0.22 * notches) : 1 + 0.22 * notches;
    this.dollyAroundScene(factor);
  }

  private distanceAhead() {
    const hit = this.nearestBoundsHit();
    return hit ? this.camera.position.distanceTo(hit) : null;
  }

  private pointerSpan() {
    const points = [...this.zoomPointers.values()];
    if (points.length < 2) return 0;
    const dx = points[0].x - points[1].x;
    const dy = points[0].y - points[1].y;
    return Math.hypot(dx, dy);
  }

  private zoomOutLimit() {
    return Math.max(this.sceneSpan, 1e-3) * 2;
  }

  /** Same cap in the sheet and in full screen. Orbit enforces it on the next update. */
  private bindZoomLimit() {
    const orbit = this.orbit;
    if (!orbit) return;
    this.refreshSceneSpan();
    const limit = this.zoomOutLimit();
    orbit.minDistance = 1e-4;
    orbit.maxDistance = limit;
    orbit.maxTargetRadius = Infinity;
    orbit.cursor.copy(this.clipCenter);
  }

  /** Camera stays within twice the scene's longest side of the scene itself. */
  private clampToScene() {
    const orbit = this.orbit;
    if (!orbit) return;
    this.refreshSceneSpan();
    const limit = this.zoomOutLimit();
    orbit.maxDistance = limit;
    if (this.zoomPointers.size === 1) return;
    const center = this.clipCenter;
    const from = this.offset.copy(this.camera.position).sub(center);
    const dist = from.length();
    if (!(dist > limit) || dist < 1e-6) return;
    const shift = this.panDelta.copy(center).addScaledVector(from, limit / dist).sub(this.camera.position);
    this.camera.position.add(shift);
    orbit.target.add(shift);
    this.camera.lookAt(orbit.target);
  }

  private dollyAroundScene(factor: number) {
    const orbit = this.orbit;
    if (!orbit || !(factor > 0) || Math.abs(factor - 1) < 1e-4) return;
    this.refreshSceneSpan();
    const center = this.clipCenter;
    const limit = this.zoomOutLimit();
    const minR = Math.max(this.sceneSpan * 0.06, 1e-3);
    const camOff = this.offset.copy(this.camera.position).sub(center);
    const dist = Math.max(camOff.length(), 1e-4);
    const next = Math.min(limit, Math.max(minR, dist * factor));
    if (Math.abs(next - dist) < 1e-5) return;
    const scale = next / dist;
    this.camera.position.copy(center).addScaledVector(camOff, scale);
    this.spinAxis.copy(orbit.target).sub(center);
    orbit.target.copy(center).addScaledVector(this.spinAxis, scale);
    this.camera.lookAt(orbit.target);
  }

  private applyPendingGesture(): boolean {
    if (!this.gestureDirty || this.zoomPointers.size < 2) {
      this.gestureDirty = false;
      return false;
    }
    this.gestureDirty = false;
    const orbit = this.orbit;
    const canvas = this.canvas;
    const pts = [...this.zoomPointers.values()];
    if (!orbit || !canvas || pts.length < 2) return false;
    const midX = (pts[0].x + pts[1].x) * 0.5;
    const midY = (pts[0].y + pts[1].y) * 0.5;
    const span = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    if (!this.gestureReady || this.gestureSpan < 1) {
      this.gestureReady = true;
      this.gestureMidX = midX;
      this.gestureMidY = midY;
      this.gestureSpan = span;
      return false;
    }
    const dx = midX - this.gestureMidX;
    const dy = midY - this.gestureMidY;
    const oldSpan = this.gestureSpan;
    this.gestureMidX = midX;
    this.gestureMidY = midY;
    this.gestureSpan = span;
    this.refreshSceneSpan();
    const dist = Math.max(this.camera.position.distanceTo(this.clipCenter), this.sceneSpan * 0.2);
    const worldPerPixel = (2 * dist * Math.tan((this.camera.fov * Math.PI) / 360)) / Math.max(canvas.clientHeight, 1);
    if (dx * dx + dy * dy > 0.25) {
      this.camera.updateMatrixWorld();
      this.camRight.setFromMatrixColumn(this.camera.matrixWorld, 0);
      this.camUp.setFromMatrixColumn(this.camera.matrixWorld, 1);
      this.panDelta.copy(this.camRight).multiplyScalar(-dx * worldPerPixel).addScaledVector(this.camUp, dy * worldPerPixel);
      this.camera.position.add(this.panDelta);
      orbit.target.add(this.panDelta);
    }
    if (oldSpan > 8 && span > 8 && Math.abs(span - oldSpan) >= 0.35) this.dollyAroundScene(oldSpan / span);
    this.camera.lookAt(orbit.target);
    return true;
  }

  private rotateAroundScene(previous: { x: number; y: number }, x: number, y: number) {
    const orbit = this.orbit;
    const canvas = this.canvas;
    if (!orbit || !canvas) return;
    this.refreshSceneSpan();
    const target = this.clipCenter;
    const height = Math.max(canvas.clientHeight, 1);
    const yaw = -((x - previous.x) / height) * Math.PI;
    const pitch = -((y - previous.y) / height) * Math.PI;
    const offset = this.offset.copy(this.camera.position).sub(target);
    if (offset.lengthSq() < 1e-8) offset.set(0, 0, Math.max(this.sceneSpan, 1));
    this.spinQuat.setFromAxisAngle(this.spinAxis.set(0, 1, 0), yaw);
    offset.applyQuaternion(this.spinQuat);
    this.spinAxis.set(0, 1, 0).cross(offset);
    if (this.spinAxis.lengthSq() > 1e-8) {
      this.spinAxis.normalize();
      this.spinQuat.setFromAxisAngle(this.spinAxis, pitch);
      offset.applyQuaternion(this.spinQuat);
    }
    const limit = this.zoomOutLimit();
    const dist = Math.min(Math.max(offset.length(), Math.max(this.sceneSpan * 0.05, 1e-3)), limit);
    offset.setLength(dist);
    this.camera.position.copy(target).add(offset);
    orbit.target.copy(target);
    this.camera.lookAt(target);
  }

  private pinchFromPointers() {
    const span = this.pointerSpan();
    if (this.pinchDistance < 1 || span < 1) {
      this.pinchDistance = span;
      return;
    }
    const ratio = span / this.pinchDistance;
    this.pinchDistance = span;
    if (!(ratio > 0) || Math.abs(ratio - 1) < 1e-4) return;
    this.dollyAroundScene(1 / ratio);
    this.wake();
  }

  private refreshSceneSpan() {
    this.ensureBounds();
    const union = this.sceneBounds.makeEmpty();
    let any = false;
    for (const model of this.activeModels()) {
      if (!model.userVisible || !model.object.visible) continue;
      const box = this.bounds.get(model.id);
      if (!box || box.isEmpty() || !finiteBox(box)) continue;
      union.union(box);
      any = true;
    }
    if (!any || union.isEmpty()) {
      this.sceneSpan = 1;
      return;
    }
    union.getSize(this.spanSize);
    union.getCenter(this.clipCenter);
    this.sceneSpan = Math.max(this.spanSize.x, this.spanSize.y, this.spanSize.z, 1e-3);
    this.clipRadius = Math.max(this.spanSize.length() * 0.5, 0.25);
  }

  private endGesture(pointerId: number) {
    this.zoomPointers.delete(pointerId);
    this.pinchDistance = this.pointerSpan();
    if (this.zoomPointers.size === 0) {
      this.zoomPending = 0;
      this.releaseDrag();
    }
    if (this.zoomPointers.size < 2) this.gestureReady = false;
  }

  private onWindowPointerEnd = (event: PointerEvent) => {
    if (!this.zoomPointers.has(event.pointerId)) return;
    this.endGesture(event.pointerId);
  };

  private onPointerCancel = (event: PointerEvent) => {
    this.endGesture(event.pointerId);
  };

  /** A cancelled finger never sends pointerup, which leaves orbit disabled. */
  private releaseDrag() {
    const transform = this.transform;
    if (transform?.dragging) transform.pointerUp(null);
    if (this.orbit && !transform?.dragging) this.orbit.enabled = true;
  }

  private ensureBounds() {
    if (!this.boundsDirty) return;
    this.boundsDirty = false;
    const keep = new Set<string>();
    for (const model of this.activeModels()) {
      keep.add(model.id);
      const box = this.bounds.get(model.id) ?? new Box3();
      box.setFromObject(model.object);
      this.bounds.set(model.id, box);
    }
    for (const id of this.bounds.keys()) if (!keep.has(id)) this.bounds.delete(id);
    if (this.selection?.visible) this.selection.update();
  }

  private nearestBoundsHit() {
    this.ensureBounds();
    const origin = this.raycaster.ray.origin;
    let best: Vector3 | null = null;
    let bestDist = Infinity;
    for (const model of this.activeModels()) {
      if (!model.object.visible) continue;
      const box = this.bounds.get(model.id);
      if (!box || box.containsPoint(origin)) continue;
      const point = this.raycaster.ray.intersectBox(box, this.aim);
      if (!point) continue;
      const dist = origin.distanceTo(point);
      if (dist < bestDist) {
        bestDist = dist;
        best = best ? best.copy(point) : point.clone();
      }
    }
    return best;
  }

  private cameraInsideModel() {
    this.ensureBounds();
    const origin = this.camera.position;
    for (const model of this.activeModels()) {
      if (!model.object.visible) continue;
      const box = this.bounds.get(model.id);
      if (box?.containsPoint(origin)) return true;
    }
    return false;
  }

  private emitSoon() {
    if (this.emitScheduled) return;
    this.emitScheduled = true;
    requestAnimationFrame(() => {
      this.emitScheduled = false;
      this.emit();
    });
  }

  private emit() {
    this.boundsDirty = true;
    this.poke();
    const active = this.activeModels();
    const selected = this.find(this.selectedId);
    const trs = selected && selected.bucket === this.mode ? readTrs(selected.object) : null;
    let triangles = 0;
    let points = 0;
    let memoryBytes = 0;
    for (const model of this.models) {
      triangles += model.triangles;
      points += countPoints(model.object);
      memoryBytes += estimateBytes(model.object);
    }
    const snapshot: Snapshot = {
      mode: this.mode,
      models: active.map(toMeta),
      selectedId: selected && selected.bucket === this.mode ? selected.id : null,
      trs,
      triangles,
      points,
      memoryBytes,
      geometries: this.renderer?.info.memory.geometries ?? 0,
      textures: this.renderer?.info.memory.textures ?? 0,
      contextLost: this.contextLost,
      unsupported: this.unsupported,
      transformMode: this.transformMode,
    };
    this.listener?.(snapshot);
  }
}

function toMeta(model: ModelRecord): Snapshot["models"][number] {
  return {
    id: model.id,
    name: model.name,
    folder: model.folder,
    fileNames: model.fileNames,
    visible: model.userVisible,
    locked: model.locked,
    triangles: model.triangles,
    points: countPoints(model.object),
    bytes: model.bytes,
    warnings: model.warnings,
    swatch: model.swatch,
    far: model.object.position.length() > OFFSET_WARN,
  };
}

function readTrs(object: Object3D): TRS {
  return {
    position: [round3(object.position.x), round3(object.position.y), round3(object.position.z)],
    rotation: [
      round3(object.rotation.x / DEG),
      round3(object.rotation.y / DEG),
      round3(object.rotation.z / DEG),
    ],
    scale: [round3(object.scale.x), round3(object.scale.y), round3(object.scale.z)],
  };
}

function disposeGrid(grid: GridHelper) {
  grid.geometry.dispose();
  const materials = Array.isArray(grid.material) ? grid.material : [grid.material];
  for (const material of materials) material.dispose();
}

function canvasOff(
  canvas: HTMLCanvasElement,
  onLost: (event: Event) => void,
  onRestored: (() => void) | null,
  onPointerDown: (event: PointerEvent) => void,
  onPointerMove: (event: PointerEvent) => void,
  onPointerUp: (event: PointerEvent) => void,
  onPointerCancel: (event: PointerEvent) => void,
  onWheel: (event: WheelEvent) => void,
) {
  canvas.removeEventListener("webglcontextlost", onLost);
  if (onRestored) canvas.removeEventListener("webglcontextrestored", onRestored);
  canvas.removeEventListener("pointerdown", onPointerDown);
  canvas.removeEventListener("pointermove", onPointerMove);
  canvas.removeEventListener("pointerup", onPointerUp);
  canvas.removeEventListener("pointercancel", onPointerCancel);
  canvas.removeEventListener("wheel", onWheel, { capture: true });
}

function pngBlob(dataUrl: string): Blob {
  const comma = dataUrl.indexOf(",");
  const header = dataUrl.slice(0, Math.max(comma, 0));
  const data = comma >= 0 ? dataUrl.slice(comma + 1) : "";
  const mime = /data:(.*?);/.exec(header)?.[1] || "image/png";
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: mime });
}
