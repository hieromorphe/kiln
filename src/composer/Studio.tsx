import { useEffect, useRef, useState, type ReactNode } from "react";
import { clsx } from "clsx";
import {
  Activity,
  Axis3d,
  Box,
  Camera,
  CircleDot,
  BoxSelect,
  Copy,
  Crosshair,
  Download,
  Eraser,
  Eye,
  EyeOff,
  FileUp,
  Focus,
  FolderOpen,
  Grid3x3,
  LayoutGrid,
  Lock,
  Maximize2,
  Move,
  Rotate3d,
  Scale,
  Sparkles,
  Trash2,
  Unlock,
  X,
} from "lucide-react";
import { filesFromDrop } from "@/composer/files";
import { desktopFiles, filesFromPicks, isDesktopApp } from "@/composer/desktop";
import { BAKE_LIMIT, TRI_HEAVY, TRI_WARN, errorText, formatBytes, formatCount, safeName } from "@/composer/format";
import { countPoints } from "@/composer/materials";
import { loadPrefs, placeMode, savePrefs, defaultPrefs, type Prefs } from "@/composer/prefs";
import type { StudioEngine } from "@/composer/engine";
import type { SceneInfo } from "@/composer/scene-store";
import type { Mode, ModelMeta, ProgressUpdate, Snapshot, TextureChoice, TransformMode } from "@/composer/types";
import type { Quality, Scale as UpscaleScale } from "@/composer/upscale-image";
import { DESKTOP_MAX_EDGE, MAX_EDGE } from "@/composer/upscale-image";

type Notice = { tone: "ok" | "warn" | "error"; text: string };
type Busy = ProgressUpdate & { started: number; cancel?: () => void };

export function Studio() {
  const engineRef = useRef<StudioEngine | null>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const fullscreenOwned = useRef(false);
  const alive = useRef(true);
  const [engine, setEngine] = useState<StudioEngine | null>(null);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [prefs, setPrefs] = useState<Prefs>(defaultPrefs);
  const [prefsReady, setPrefsReady] = useState(false);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [lastError, setLastError] = useState<string | null>(null);
  const [diagOpen, setDiagOpen] = useState(false);
  const [solo, setSolo] = useState(false);
  const [viewing, setViewing] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [armClear, setArmClear] = useState(false);
  const [fileBase, setFileBase] = useState("kiln-scene");
  const [nameDirty, setNameDirty] = useState(false);
  const [meters, setMeters] = useState("");
  const [bakeOverride, setBakeOverride] = useState<boolean | null>(null);
  const [upscaleScale, setUpscaleScale] = useState<UpscaleScale>(2);
  const [upscaleQuality, setUpscaleQuality] = useState<Quality>("fast");
  const [upscaleNote, setUpscaleNote] = useState<string | null>(null);
  const [upscaleConfirm, setUpscaleConfirm] = useState<string | null>(null);
  const [savedScene, setSavedScene] = useState<SceneInfo | null>(null);
  const folderRef = useRef<HTMLInputElement>(null);
  const filesRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    alive.current = true;
    setPrefs(loadPrefs());
    setPrefsReady(true);
    let next: StudioEngine | null = null;
    let cancelled = false;
    void import("@/composer/engine")
      .then(({ StudioEngine: Engine }) => {
        if (cancelled) return;
        next = new Engine();
        next.setListener((snapshot) => {
          if (alive.current) setSnap(snapshot);
        });
        next.setMode(loadPrefs().mode);
        engineRef.current = next;
        setEngine(next);
      })
      .catch((err) => {
        if (cancelled) return;
        const text = errorText(err);
        setLastError(text);
        setNotice({ tone: "error", text: `The 3D view did not start. ${text}` });
      });
    void import("@/composer/scene-store").then(({ sceneInfo }) =>
      sceneInfo().then((info) => {
        if (!cancelled) setSavedScene(info);
      }),
    );
    return () => {
      cancelled = true;
      alive.current = false;
      next?.dispose();
      if (engineRef.current === next) engineRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!engine || !prefsReady) return;
    engine.setGrid(prefs.grid);
    engine.setAxes(prefs.axes);
    engine.setDpr(prefs.dpr);
    engine.setDoubleSide(prefs.doubleSide);
    engine.setSnap(
      prefs.snapMove ? prefs.snapMoveStep : null,
      prefs.snapRotate ? prefs.snapRotateStep : null,
    );
    engine.setMode(prefs.mode);
    savePrefs(prefs);
  }, [engine, prefs, prefsReady]);

  useEffect(() => {
    engine?.setIsolate(solo);
  }, [engine, solo]);

  useEffect(() => {
    engine?.setViewing(viewing);
    const frame = requestAnimationFrame(() => engine?.resize());
    return () => cancelAnimationFrame(frame);
  }, [engine, viewing]);

  useEffect(() => {
    const onChange = () => {
      if (!document.fullscreenElement && fullscreenOwned.current) {
        fullscreenOwned.current = false;
        setViewing(false);
      }
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  useEffect(() => {
    if (nameDirty || !snap) return;
    const selected = snap.models.find((model) => model.id === snap.selectedId);
    setFileBase(selected?.name || (prefs.mode === "composer" ? "kiln-scene" : "model"));
  }, [snap, nameDirty, prefs.mode]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")) return;
      const current = engineRef.current;
      const selected = current ? snap?.selectedId : null;
      if (!current || busy) return;
      const key = event.key.toLowerCase();
      if (event.key === "Escape") {
        if (viewing) {
          setViewing(false);
          if (fullscreenOwned.current && document.fullscreenElement) {
            fullscreenOwned.current = false;
            void document.exitFullscreen().catch(() => undefined);
          }
          return;
        }
        current.select(null);
        return;
      }
      if ((event.key === "Delete" || event.key === "Backspace") && selected) {
        event.preventDefault();
        current.remove(selected);
        return;
      }
      if ((event.metaKey || event.ctrlKey) && key === "d" && selected) {
        event.preventDefault();
        current.duplicate(selected);
        return;
      }
      if (key === "f") current.frame(viewing ? null : (selected ?? null));
      if (key === "g") current.setTransformMode("translate");
      if (key === "r") current.setTransformMode("rotate");
      if (key === "s" && !event.metaKey && !event.ctrlKey) current.setTransformMode("scale");
      if (key === "h" && selected) {
        const model = snap?.models.find((item) => item.id === selected);
        if (model) current.setVisible(selected, !model.visible);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, snap, viewing]);

  const selected = snap?.models.find((model) => model.id === snap.selectedId) ?? null;
  const desktop = isDesktopApp();
  const phone = typeof window !== "undefined" && window.kiln?.phone === true;
  const widePhone = phone && (window.kiln?.ramGb ?? 0) >= 10;
  const wide = desktop || widePhone;
  const roomy = desktop || phone;
  const versionLabel = import.meta.env.VITE_KILN_VERSION || "1.0.56";

  useEffect(() => {
    if (!selected?.id || !engine) return;
    const side = engine.longestSide(selected.id);
    if (!(side > 0)) return;
    setMeters(side >= 100 ? side.toFixed(1) : side >= 1 ? side.toFixed(2) : side.toPrecision(3));
  }, [selected?.id, engine]);
  const bakeDefault = (snap?.triangles ?? 0) <= BAKE_LIMIT;
  const bake = bakeOverride ?? bakeDefault;
  const visibleCount = snap?.models.filter((model) => model.visible).length ?? 0;

  function updatePrefs(patch: Partial<Prefs>) {
    setPrefs((current) => ({ ...current, ...patch }));
  }

  function enterView() {
    setViewing(true);
    const node = shellRef.current;
    if (!node?.requestFullscreen) return;
    void node.requestFullscreen().then(
      () => {
        fullscreenOwned.current = true;
      },
      () => undefined,
    );
  }

  function exitView() {
    setViewing(false);
    if (fullscreenOwned.current && document.fullscreenElement) {
      fullscreenOwned.current = false;
      void document.exitFullscreen().catch(() => undefined);
    }
  }

  function setMode(mode: Mode) {
    setArmClear(false);
    updatePrefs({ mode });
  }

  async function ingest(fileList: File[]) {
    const current = engineRef.current;
    if (!current || busy || fileList.length === 0) return;
    const started = Date.now();
    const groupAsOne = prefs.mode === "exporter";
    if (groupAsOne) current.releaseCurrent();
    setNotice(null);
    setUpscaleNote(null);
    setUpscaleConfirm(null);
    setBusy({ title: "Reading files…", progress: 0.02, started });
    try {
      const { loadFiles } = await import("@/composer/load-model");
      const models = await loadFiles(
        fileList,
        {
          lowMemory: prefs.lowMemory,
          doubleSide: prefs.doubleSide,
          place: placeMode(prefs),
          groupAsOne,
          decimate: prefs.decimate,
        },
        (progress) => {
          if (alive.current) setBusy({ ...progress, started });
        },
      );
      if (!alive.current || !engineRef.current) return;
      let lastId = "";
      for (const model of models) {
        lastId = engineRef.current.addModel(model, prefs.mode, { select: false, frame: false });
      }
      if (lastId) engineRef.current.select(lastId);
      engineRef.current.frame(null);
      const warnings = models.flatMap((model) => model.warnings);
      const triangles = models.reduce((sum, model) => sum + model.triangles, 0);
      const points = models.reduce((sum, model) => sum + countPoints(model.object), 0);
      const summary = `Loaded ${models.map((model) => model.name).join(", ")} · ${amountLabel(triangles, points)}`;
      setNotice({
        tone: warnings.length ? "warn" : "ok",
        text: warnings.length ? `${summary}. ${warnings[0]}` : `${summary}.`,
      });
      if (!nameDirty && models[0]) setFileBase(models.length === 1 ? models[0].name : models[0].folder);
    } catch (err) {
      const text = errorText(err);
      setLastError(text);
      setNotice({ tone: "error", text });
    } finally {
      if (alive.current) setBusy(null);
    }
  }

  async function receiveDrop(data: DataTransfer | null) {
    if (!data || busy || desktop) return;
    try {
      await ingest(await filesFromDrop(data));
    } catch (err) {
      const text = errorText(err);
      setLastError(text);
      setNotice({ tone: "error", text });
    }
  }

  async function writeScene(current: StudioEngine, started: number) {
    const { saveScene } = await import("@/composer/scene-store");
    const info = await saveScene(current.pieces(), { name: fileBase, mode: prefs.mode }, (progress) => {
      if (alive.current) setBusy({ ...progress, started });
    });
    if (alive.current) setSavedScene(info);
    return info;
  }

  async function runSave() {
    const current = engineRef.current;
    if (!current || busy) return;
    const started = Date.now();
    setBusy({ title: "Saving scene…", progress: 0.02, started });
    try {
      await writeScene(current, started);
      if (!alive.current) return;
      setNotice({
        tone: "ok",
        text: "Scene saved in this browser. Reopen Kiln and choose Restore to keep editing.",
      });
    } catch (err) {
      const text = errorText(err);
      setLastError(text);
      setNotice({ tone: "error", text });
    } finally {
      if (alive.current) setBusy(null);
    }
  }

  async function runRestore() {
    const current = engineRef.current;
    if (!current || busy || !savedScene) return;
    const started = Date.now();
    setBusy({ title: "Restoring scene…", progress: 0.04, started });
    try {
      const { readScene } = await import("@/composer/scene-store");
      const { info, models } = await readScene((progress) => {
        if (alive.current) setBusy({ ...progress, started });
      });
      if (!alive.current || engineRef.current !== current) return;
      if (prefs.mode !== info.mode) updatePrefs({ mode: info.mode });
      current.replaceScene(models, info.mode);
      setFileBase(info.name);
      setNameDirty(true);
      setNotice({
        tone: "ok",
        text: `Restored ${models.length} ${models.length === 1 ? "model" : "models"}. You can keep editing.`,
      });
    } catch (err) {
      const text = errorText(err);
      setLastError(text);
      setNotice({ tone: "error", text });
    } finally {
      if (alive.current) setBusy(null);
    }
  }

  async function runDiscardSave() {
    const { clearScene } = await import("@/composer/scene-store");
    await clearScene();
    if (alive.current) setSavedScene(null);
  }

  async function runScreenshot() {
    const current = engineRef.current;
    if (!current || busy) return;
    const visible = (snap?.models ?? []).some((model) => model.visible);
    if (!visible) {
      setNotice({ tone: "error", text: "Nothing visible to photograph. Turn a model back on, or load one." });
      return;
    }
    try {
      const { downloadBlob } = await import("@/composer/export-scene");
      const shot = current.capturePng();
      const stamp = new Date();
      const pad = (value: number) => String(value).padStart(2, "0");
      const tag = `${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}-${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}`;
      const name = `${safeName(fileBase)}-${tag}.png`;
      const kept = await downloadBlob(shot, name);
      if (!kept) {
        setNotice({ tone: "warn", text: "Screenshot save cancelled." });
        return;
      }
      setNotice({
        tone: "ok",
        text: `${roomy ? "Saved" : "Downloaded"} ${name}. Move the view and take another whenever you want.`,
      });
    } catch (err) {
      const text = errorText(err);
      setLastError(text);
      setNotice({ tone: "error", text });
    }
  }

  async function runExport(scope: "visible" | "each" | "obj") {
    const current = engineRef.current;
    if (!current || busy) return;
    const started = Date.now();
    const models = (snap?.models ?? []).filter((model) => model.visible);
    if (models.length === 0) {
      setNotice({ tone: "error", text: "Nothing visible to export. Turn a model back on, or load one." });
      return;
    }
    try {
      const { directoryOfSave, downloadBlob, exportObj, exportScene, saveBeside, saveBlob } = await import("@/composer/export-scene");
      let shot: Blob | null = null;
      let shotError = "";
      if (prefs.screenshot && scope !== "obj") {
        try {
          shot = current.capturePng();
        } catch (err) {
          shotError = errorText(err);
        }
      }
      let preserved = false;
      let preserveError = "";
      if (scope === "each") {
        try {
          await writeScene(current, started);
          preserved = true;
        } catch (err) {
          preserveError = errorText(err);
        }
      }
      if (scope === "obj") {
        setBusy({ title: "Writing OBJ…", detail: "Geometry, materials, and photos.", progress: 0.15, started });
        const result = await exportObj(current.exportRoots(), fileBase, (progress) => {
          if (alive.current) setBusy({ ...progress, started });
        });
        const objPath = await saveBlob(result.obj, result.objName);
        if (!objPath) {
          setNotice({ tone: "warn", text: "Save cancelled." });
          return;
        }
        const folder = directoryOfSave(objPath);
        const mtlKept = await saveBeside(folder, result.mtl, result.mtlName);
        if (!mtlKept) {
          setNotice({ tone: "warn", text: `Saved ${result.objName}. The MTL save was cancelled.` });
          return;
        }
        let written = 0;
        for (const texture of result.textures) {
          const kept = await saveBeside(folder, texture.blob, texture.name);
          if (kept) written += 1;
        }
        const photos = written === 1 ? "1 photo" : `${written} photos`;
        const verb = roomy ? "Saved" : "Downloaded";
        setNotice({
          tone: written === result.textures.length ? "ok" : "warn",
          text:
            written > 0
              ? `${verb} ${result.objName}, ${result.mtlName}, and ${photos}. The MTL points at those PNG files.`
              : result.points > 0
                ? `${verb} ${result.objName}. Point cloud. Colors, when the file has them, are stored on the vertices.`
                : `${verb} ${result.objName} and ${result.mtlName}. No photo was on the model to save beside them.`,
        });
        return;
      }
      const batches = scope === "each" ? models : [null];
      let note = "";
      for (const model of batches) {
        const roots = current.exportRoots(model ? [model.id] : undefined);
        const filename = model?.name || fileBase;
        const result = await exportScene(
          {
            roots,
            filename,
            format: prefs.format,
            maxTexture: prefs.maxTexture,
            optimize: prefs.optimize,
            bake,
          },
          (progress) => {
            if (alive.current) {
              setBusy({
                ...progress,
                title: model ? `${progress.title} · ${model.name}` : progress.title,
                started,
              });
            }
          },
        );
        const kept = await downloadBlob(result.blob, result.filename);
        if (!kept) {
          setNotice({ tone: "warn", text: "Save cancelled." });
          return;
        }
        if (result.note) note = result.note;
        if (scope === "each") await delay(400);
      }
      const verb = roomy ? "Saved" : "Downloaded";
      const label =
        scope === "each"
          ? preserved
            ? `${verb} each visible model. The arrangement is saved in this browser — reopen Kiln and choose Restore to keep editing.`
            : `${verb} each visible model. The arrangement could not be saved (${preserveError}).`
          : `${verb} the full composition as ${fileBase}.${prefs.format}.`;
      if (shot) {
        const shotKept = await downloadBlob(shot, `${safeName(fileBase)}.png`);
        if (!shotKept) {
          setNotice({ tone: "warn", text: `${label} The screenshot save was cancelled.` });
          return;
        }
      }
      const withShot = shot
        ? `${label} A PNG of this view ${roomy ? "saved" : "downloaded"} beside it.`
        : shotError
          ? `${label} The screenshot could not be saved.`
          : label;
      setNotice({ tone: note || shotError ? "warn" : "ok", text: note ? `${withShot} ${note}` : withShot });
    } catch (err) {
      const text = errorText(err);
      setLastError(text);
      setNotice({ tone: "error", text });
    } finally {
      if (alive.current) setBusy(null);
    }
  }

  async function runWebExport() {
    const current = engineRef.current;
    if (!current || busy) return;
    const started = Date.now();
    const models = (snap?.models ?? []).filter((model) => model.visible);
    if (models.length === 0) {
      setNotice({ tone: "error", text: "Nothing visible to export. Turn a model back on, or load one." });
      return;
    }
    try {
      const { downloadBlob } = await import("@/composer/export-scene");
      const { exportWebScene } = await import("@/composer/web-export");
      const result = await exportWebScene(current.exportRoots(), fileBase, (progress) => {
        if (alive.current) setBusy({ ...progress, started });
      });
      const kept = await downloadBlob(result.blob, result.filename);
      if (!kept) {
        setNotice({ tone: "warn", text: "Save cancelled." });
        return;
      }
      setNotice({ tone: "ok", text: `Saved the web version. ${result.note}` });
    } catch (err) {
      const text = errorText(err);
      setLastError(text);
      setNotice({ tone: "error", text });
    } finally {
      if (alive.current) setBusy(null);
    }
  }

  async function runDiskDecimate() {
    const bridge = window.kiln;
    if (!bridge?.decimateArchive || busy) return;
    const started = Date.now();
    const stop = bridge.onDecimateProgress?.((progress) => {
      if (!alive.current) return;
      setBusy({
        title: progress.title || "Decimating archive…",
        detail: progress.detail || "The scan stays on disk. This view is not loading it.",
        progress: progress.progress ?? 0.1,
        started,
      });
    });
    setBusy({
      title: "Decimating archive…",
      detail: "Choose the archive, then where to write the web GLB.",
      progress: 0.02,
      started,
    });
    try {
      const result = await bridge.decimateArchive();
      if (!alive.current) return;
      if (!result) {
        setNotice({ tone: "warn", text: "Decimation cancelled." });
        return;
      }
      setNotice({ tone: "ok", text: result.note });
    } catch (err) {
      const text = errorText(err);
      setLastError(text);
      setNotice({ tone: "error", text });
    } finally {
      stop?.();
      if (alive.current) setBusy(null);
    }
  }

  async function runEnhance(force: boolean) {
    const current = engineRef.current;
    if (!current || busy) return;
    const id = snap?.selectedId ?? snap?.models.find((model) => model.visible)?.id;
    if (!id) {
      setNotice({ tone: "error", text: "Load a model before enhancing its texture." });
      return;
    }
    const started = Date.now();
    const abort = new AbortController();
    setUpscaleConfirm(null);
    setBusy({
      title: "Enhancing texture",
      detail: "Starting…",
      progress: 0.02,
      started,
      cancel: () => abort.abort(),
    });
    try {
      const result = await current.enhanceTexture(id, {
        scale: upscaleScale,
        quality: upscaleQuality,
        force,
        maxEdge: wide ? DESKTOP_MAX_EDGE : MAX_EDGE,
        signal: abort.signal,
        onProgress: (progress) => {
          if (!alive.current) return;
          setBusy((currentBusy) =>
            currentBusy ? { ...currentBusy, ...progress, started, cancel: () => abort.abort() } : currentBusy,
          );
        },
      });
      if (!alive.current) return;
      if (result.status === "cancelled") {
        setNotice({ tone: "warn", text: "Texture enhance cancelled." });
        return;
      }
      if (result.status === "confirm") {
        setUpscaleConfirm(result.message);
        return;
      }
      if (result.status === "empty" || result.status === "error") {
        if (result.status === "error") setLastError(result.message);
        setNotice({ tone: result.status === "error" ? "error" : "warn", text: result.message });
        setUpscaleNote(result.message);
        return;
      }
      let text = result.message;
      const long = Math.max(result.width, result.height);
      if (prefs.maxTexture && long > prefs.maxTexture) {
        const cap: TextureChoice = long <= 1024 ? 1024 : long <= 2048 ? 2048 : long <= 4096 || !wide ? 4096 : 8192;
        if (cap !== prefs.maxTexture) {
          updatePrefs({ maxTexture: cap });
          text = `${text} Export cap raised to ${cap} so the new texture is kept.`;
        }
      }
      setUpscaleNote(text);
      setNotice({ tone: result.fallback ? "warn" : "ok", text });
    } catch (err) {
      const text = errorText(err);
      setLastError(text);
      setNotice({ tone: "error", text });
    } finally {
      if (alive.current) setBusy(null);
    }
  }

  async function addSamples(kind: "set" | "single") {
    const current = engineRef.current;
    if (!current || busy) return;
    const bucket: Mode = kind === "single" ? "exporter" : "composer";
    if (kind === "single") current.clearBucket("exporter");
    if (prefs.mode !== bucket) updatePrefs({ mode: bucket });
    const { createSamples } = await import("@/composer/sample-scene");
    if (!alive.current || engineRef.current !== current) return;
    const models = createSamples(kind, placeMode(prefs));
    let lastId = "";
    for (const model of models) lastId = current.addModel(model, bucket, { select: false, frame: false });
    if (lastId) current.select(lastId);
    current.frame(null);
    setNotice({
      tone: "ok",
      text: "Sample fragments are in the scene. They are procedural stand-ins so you can try the tools without a scan.",
    });
  }

  const busyRef = useRef(false);
  busyRef.current = Boolean(busy);
  const replaceRef = useRef(false);
  replaceRef.current = prefs.mode === "exporter";
  const ingestRef = useRef<(files: File[]) => void>(() => undefined);
  ingestRef.current = (files) => {
    void ingest(files);
  };

  useEffect(() => {
    if (!desktop) return;
    const onState = (event: Event) => {
      setDragOver(Boolean((event as CustomEvent<boolean>).detail));
    };
    let lastKey = "";
    let lastAt = 0;
    const loadPaths = (paths: string[], fileCount = paths.length) => {
      setDragOver(false);
      if (busyRef.current) return;
      const key = paths.join("\n");
      const now = Date.now();
      if (key && key === lastKey && now - lastAt < 1500) return;
      lastKey = key;
      lastAt = now;
      if (paths.length === 0) {
        if (fileCount) {
          const text = "Kiln could not read that drop. Use Open folder if it keeps happening.";
          setLastError(text);
          setNotice({ tone: "error", text });
        }
        return;
      }
      const openDropped = window.kiln?.openDropped;
      if (!openDropped) return;
      setNotice({ tone: "ok", text: paths.length === 1 ? "Opening the drop…" : `Opening ${paths.length} dropped items…` });
      void openDropped(paths)
        .then((picks) => {
          if (!picks || picks.length === 0) {
            const text = "No model in that drop. Include an OBJ, PLY, GLB, or glTF.";
            setLastError(text);
            setNotice({ tone: "error", text });
            return;
          }
          if (replaceRef.current) engineRef.current?.releaseCurrent();
          return filesFromPicks(picks).then((files) => ingestRef.current(files));
        })
        .catch((err) => {
          const text = errorText(err);
          setLastError(text);
          setNotice({ tone: "error", text });
        });
    };
    const onDrop = (event: Event) => {
      const detail = (event as CustomEvent<{ paths?: string[]; fileCount?: number; error?: string }>).detail;
      if (detail?.error) {
        setDragOver(false);
        setLastError(detail.error);
        setNotice({ tone: "error", text: detail.error });
        return;
      }
      loadPaths(detail?.paths ?? [], detail?.fileCount ?? 0);
    };
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { source?: string; paths?: string[] } | null;
      if (!data || data.source !== "kiln-os-drop" || !Array.isArray(data.paths)) return;
      loadPaths(data.paths, data.paths.length);
    };
    window.addEventListener("kiln-drag-state", onState);
    window.addEventListener("kiln-native-drop", onDrop);
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("kiln-drag-state", onState);
      window.removeEventListener("kiln-native-drop", onDrop);
      window.removeEventListener("message", onMessage);
    };
  }, [desktop]);

  return (
    <div
      ref={shellRef}
      className={clsx("app-shell", viewing && "is-viewing")}
      onDragOver={(event) => {
        event.preventDefault();
        if (!desktop && event.dataTransfer) event.dataTransfer.dropEffect = "copy";
        if (!busy && !desktop) setDragOver(true);
      }}
      onDragLeave={() => {
        if (!desktop) setDragOver(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        if (desktop) return;
        setDragOver(false);
        void receiveDrop(event.dataTransfer);
      }}
    >
      <header className="topbar">
        <div className="brand">
          <div className="mark" aria-hidden="true">
            <span />
          </div>
          <div>
            <p className="brand-name">Kiln</p>
            <p className="brand-sub">{phone ? `Phone · ${versionLabel}` : desktop ? `Desktop app · ${versionLabel}` : `Web · ${versionLabel}`}</p>
          </div>
        </div>
        <nav className="modes" aria-label="Studio mode">
          <button type="button" className={clsx("btn", prefs.mode === "composer" && "is-on")} onClick={() => setMode("composer")}>
            Scene Composer
          </button>
          <button type="button" className={clsx("btn", prefs.mode === "exporter" && "is-on")} onClick={() => setMode("exporter")}>
            Model Exporter
          </button>
        </nav>
        <div className="top-actions">
          <button type="button" className={clsx("btn btn-ghost", diagOpen && "is-on")} aria-label="Diagnostics" title="Diagnostics" onClick={() => setDiagOpen((open) => !open)}>
            <Activity size={16} />
            <span className="btn-text">Diagnostics</span>
          </button>
        </div>
      </header>

      <div className="workspace">
        <section className="viewport-wrap" aria-label="Viewport">
          <div className="viewport-stage">
          {engine ? <Viewport engine={engine} /> : null}
          {dragOver ? <div className="drag-veil">Drop the scan folder</div> : null}
          {snap && snap.models.length === 0 && !busy && !viewing ? (
            <div className="drop-hint">
              <div className="drop-card">
                <p className="section-label">{prefs.mode === "exporter" ? "One folder" : "Empty scene"}</p>
                <h2>{prefs.mode === "exporter" ? "Load a scan to export" : "Drop a scan folder"}</h2>
                <p className="note">
                  {prefs.mode === "exporter"
                    ? "OBJ, PLY, GLB, or glTF. Missing textures won’t stop the load."
                    : "OBJ, PLY, GLB, or glTF. MTL and PNG or JPEG come along when the file needs them."}
                </p>
                {savedScene ? (
                  <div className="row">
                    <button type="button" className="btn btn-primary" disabled={Boolean(busy) || !engine} onClick={() => void runRestore()}>
                      Restore scene
                    </button>
                    <button type="button" className="btn" disabled={Boolean(busy)} onClick={() => void runDiscardSave()}>
                      Discard
                    </button>
                  </div>
                ) : null}
                {savedScene ? (
                  <p className="note">
                    A scene from {savedWhen(savedScene.savedAt)} is saved on this device ({savedScene.count}{" "}
                    {savedScene.count === 1 ? "model" : "models"}).
                  </p>
                ) : null}
              </div>
            </div>
          ) : null}
          {notice && !viewing ? (
            <div className={clsx("notice", notice.tone === "error" && "notice-error", notice.tone === "warn" && "notice-warn")} role="status">
              <p>{notice.text}</p>
              <button type="button" className="icon-btn" aria-label="Dismiss" onClick={() => setNotice(null)}>
                <X size={16} />
              </button>
            </div>
          ) : null}
          {busy ? <BusyOverlay busy={busy} /> : null}
          {snap?.unsupported ? (
            <div className="overlay">
              <div className="overlay-card">
                <h2>WebGL isn’t available</h2>
                <p className="note">Kiln needs WebGL to show models. Try a current version of Chrome, Edge, or Firefox.</p>
              </div>
            </div>
          ) : null}
          {snap?.contextLost ? (
            <div className="overlay">
              <div className="overlay-card">
                <h2>The GPU reset this view</h2>
                <p className="note">
                  That usually means the scan ran out of graphics memory. Close other tabs, remove a model, turn on low-memory mode, then reload.
                </p>
                <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
                  Reload studio
                </button>
              </div>
            </div>
          ) : null}
          {viewing ? (
            <div className="viewer-bar">
              <div className="viewer-actions">
                <button type="button" className="btn viewer-exit" onClick={exitView}>
                  <X size={16} />
                  Close
                </button>
              </div>
              <p className="viewer-hint">Zoom follows the view. Turn, then keep going. Frame returns home.</p>
            </div>
          ) : null}
          </div>
          <div className="toolbar">
            <div className="seg" role="group" aria-label="Transform mode">
              <ModeButton mode="translate" current={snap?.transformMode} icon={<Move size={16} />} label="Move" hint="G" engine={engine} />
              <ModeButton mode="rotate" current={snap?.transformMode} icon={<Rotate3d size={16} />} label="Rotate" hint="R" engine={engine} />
              <ModeButton mode="scale" current={snap?.transformMode} icon={<Scale size={16} />} label="Scale" hint="S" engine={engine} />
            </div>
            <button type="button" className="btn" onClick={() => engine?.frame(viewing ? null : (snap?.selectedId ?? null))} title={viewing ? "Frame (F) — return home" : "Frame (F)"} aria-label="Frame">
              <Focus size={16} />
              <span className="btn-text">Frame</span>
            </button>
            <button
              type="button"
              className={clsx("btn", viewing && "is-on")}
              onClick={viewing ? exitView : enterView}
              title={viewing ? "Exit full screen" : "Full screen"}
              aria-label={viewing ? "Exit full screen" : "Full screen"}
              aria-pressed={viewing}
            >
              <Maximize2 size={16} />
              <span className="btn-text">Full screen</span>
            </button>
            <button type="button" className="icon-btn" title="Save screenshot" aria-label="Save screenshot" disabled={Boolean(busy) || visibleCount === 0} onClick={() => void runScreenshot()}>
              <Camera size={16} />
            </button>
            <button type="button" className={clsx("icon-btn", prefs.grid && "is-on")} aria-pressed={prefs.grid} title="Grid" onClick={() => updatePrefs({ grid: !prefs.grid })}>
              <Grid3x3 size={16} />
            </button>
            <button type="button" className={clsx("icon-btn", prefs.axes && "is-on")} aria-pressed={prefs.axes} title="Axes" onClick={() => updatePrefs({ axes: !prefs.axes })}>
              <Axis3d size={16} />
            </button>
            <button type="button" className={clsx("btn toolbar-extra", solo && "is-on")} aria-pressed={solo} aria-label="Solo" title="Solo" onClick={() => setSolo((value) => !value)}>
              <BoxSelect size={16} />
              <span className="btn-text">Solo</span>
            </button>
            <label className="toolbar-view" title="How sharp the still view is. Turns and zooms draw lighter, then sharpen when you let go.">
              <span className="btn-text">View</span>
              <select
                className="select"
                aria-label="Viewport quality"
                value={String(prefs.dpr)}
                onChange={(event) => updatePrefs({ dpr: Number(event.target.value) })}
              >
                <option value="1">Performance</option>
                <option value="1.5">Balanced</option>
                <option value="2">Sharp</option>
              </select>
            </label>
          </div>
        </section>

        <div className="sheet">
        <aside className="panel panel-models">
          <div className="panel-body">
            <div className="stack">
              <p className="section-label">{prefs.mode === "exporter" ? "1 · Load" : "Models"}</p>
              <p className="note lead">
                {prefs.mode === "exporter"
                  ? "One model becomes one GLB. OBJ, PLY, GLB, or glTF, including a point cloud. Loading again replaces the current model."
                  : "Drop a folder, or add OBJ, PLY, GLB, and glTF. A point-cloud PLY stays in the scene beside any mesh."}
              </p>
              <div className="row">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={Boolean(busy) || !engine}
                  onClick={() => {
                    if (!window.kiln?.openFolder) {
                      folderRef.current?.click();
                      return;
                    }
                    void desktopFiles("folder", () => {
                      if (prefs.mode === "exporter") engineRef.current?.releaseCurrent();
                    })
                      .then((files) => {
                        if (files) void ingest(files);
                      })
                      .catch((err) => setNotice({ tone: "error", text: errorText(err) }));
                  }}
                >
                  <FolderOpen size={16} />
                  Open folder
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={Boolean(busy) || !engine}
                  onClick={() => {
                    if (!window.kiln?.openFiles) {
                      filesRef.current?.click();
                      return;
                    }
                    void desktopFiles("files", () => {
                      if (prefs.mode === "exporter") engineRef.current?.releaseCurrent();
                    })
                      .then((files) => {
                        if (files) void ingest(files);
                      })
                      .catch((err) => setNotice({ tone: "error", text: errorText(err) }));
                  }}
                >
                  <FileUp size={16} />
                  Add files
                </button>
              </div>
              <button
                type="button"
                className="btn btn-block"
                disabled={Boolean(busy) || !engine}
                onClick={() => addSamples(prefs.mode === "exporter" ? "single" : "set")}
              >
                <Box size={16} />
                Load sample fragments
              </button>
              {prefs.mode === "composer" ? (
                <>
                  <button
                    type="button"
                    className="btn btn-block"
                    disabled={Boolean(busy) || visibleCount < 2}
                    onClick={() => {
                      const name = engine?.composeNext();
                      if (!name) {
                        setNotice({ tone: "warn", text: "Load at least two unlocked models to compose a scene." });
                        return;
                      }
                      setNotice({
                        tone: "ok",
                        text: `${name}. Only those position fields changed. Compose again for the next arrangement.`,
                      });
                    }}
                  >
                    <LayoutGrid size={16} />
                    Compose scene
                  </button>
                  <p className="note">
                    Garden (x), Forest (x, y), or Multiverse (x, y, z). Nothing is dropped onto a ground. Locked models stay where they are.
                  </p>
                </>
              ) : null}
              <label className="field-label">
                Decimate large scans
                <select
                  className="select"
                  value={prefs.decimate}
                  onChange={(event) => updatePrefs({ decimate: event.target.value as Prefs["decimate"] })}
                >
                  <option value="auto">{wide ? "Auto · over 2 GB" : phone ? "Auto · over 1 GB" : "Auto · over 400 MB"}</option>
                  <option value="2000000">2 million triangles</option>
                  <option value="1000000">1 million triangles</option>
                  <option value="500000">500 thousand triangles</option>
                  <option value="off">Off · full detail</option>
                </select>
              </label>
              <p className="note">
                {wide
                  ? "Files past about 2 GB are thinned to 1 million triangles while they load. Under that, the full scan is kept. Pick a size to thin any scan. Textures can stay at 8192."
                  : phone
                    ? "Files past about 1 GB are thinned to 1 million triangles while they load. Under that, this phone keeps the full scan. Textures stay at 4096."
                    : "OBJ, GLB, and glTF files past about 400 MB are thinned to 1 million triangles while they load, instead of crashing the tab. Pick a size to thin any scan. Textures stay."}
              </p>
              <input
                ref={folderRef}
                className="file-pick"
                type="file"
                multiple
                onChange={(event) => {
                  const list = event.target.files ? Array.from(event.target.files) : [];
                  event.target.value = "";
                  void ingest(list);
                }}
                {...{ webkitdirectory: "", directory: "" }}
              />
              <input
                ref={filesRef}
                className="file-pick"
                type="file"
                multiple
                accept=".obj,.ply,.mtl,.png,.jpg,.jpeg,.webp,.tif,.tiff,.glb,.gltf,.bin"
                onChange={(event) => {
                  const list = event.target.files ? Array.from(event.target.files) : [];
                  event.target.value = "";
                  void ingest(list);
                }}
              />
            </div>

            {snap && snap.triangles > TRI_WARN ? (
              <p className="callout">
                <strong>{snap.triangles > TRI_HEAVY ? "Very heavy scene." : "Heavy scene."}</strong>{" "}
                {formatCount(snap.triangles)} triangles are loaded. Hide models you aren’t moving, or turn on low-memory mode before the next scan.
              </p>
            ) : null}

            <div className="model-list">
              {snap?.models.map((model) => (
                <ModelCard
                  key={model.id}
                  model={model}
                  selected={model.id === snap.selectedId}
                  disabled={Boolean(busy) || !engine}
                  onSelect={() => engine?.select(model.id)}
                  onRename={(name) => engine?.rename(model.id, name)}
                  onVisible={(visible) => engine?.setVisible(model.id, visible)}
                  onLock={(locked) => engine?.setLocked(model.id, locked)}
                  onDelete={() => engine?.remove(model.id)}
                />
              ))}
            </div>

            <div className="row">
              <button type="button" className="btn" disabled={!snap?.models.length || Boolean(busy)} onClick={() => engine?.setAllVisible(true)}>
                Show all
              </button>
              <button type="button" className="btn" disabled={!snap?.models.length || Boolean(busy)} onClick={() => engine?.setAllVisible(false)}>
                Hide all
              </button>
              <button
                type="button"
                className={clsx("btn", armClear && "btn-danger")}
                disabled={!snap?.models.length || Boolean(busy)}
                onClick={() => {
                  if (!armClear) {
                    setArmClear(true);
                    return;
                  }
                  engine?.clearBucket(prefs.mode);
                  setArmClear(false);
                  setUpscaleNote(null);
                  setUpscaleConfirm(null);
                }}
              >
                {armClear ? "Confirm clear" : "Clear"}
              </button>
            </div>
          </div>
        </aside>

        <aside className="panel panel-side">
          <div className="panel-body">
            <section className="stack">
              <p className="section-label">{prefs.mode === "exporter" ? "2 · Place" : "Transform"}</p>
              {selected ? (
                <>
                  <label className="field-label">
                    Name
                    <input className="field" value={selected.name} onChange={(event) => engine?.rename(selected.id, event.target.value)} />
                  </label>
                  {selected.far ? (
                    <p className="callout">
                      This scan is far from the origin, so the gizmo can jitter. Ground or center it before you nudge it.
                    </p>
                  ) : null}
                  <div className="row">
                    <button type="button" className="btn" disabled={selected.locked} onClick={() => engine?.center(selected.id)}>
                      <Crosshair size={16} />
                      Center
                    </button>
                    <button type="button" className="btn" disabled={selected.locked} onClick={() => engine?.ground(selected.id)}>
                      Ground
                    </button>
                    <button type="button" className="btn" disabled={selected.locked} onClick={() => engine?.resetTransform(selected.id)}>
                      Reset
                    </button>
                  </div>
                  <div className="row">
                    <button type="button" className="btn" disabled={Boolean(busy) || !engine} onClick={() => engine?.duplicate(selected.id)}>
                      <Copy size={16} />
                      Duplicate
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={Boolean(busy)}
                      onClick={() => {
                        const id = selected.id;
                        const current = engine;
                        if (!current) return;
                        const started = Date.now();
                        setNotice(null);
                        setBusy({ title: "Fixing normals…", detail: "One pass over the surface.", progress: null, started });
                        window.setTimeout(() => {
                          current.fixNormals(id);
                          if (!alive.current) return;
                          setBusy(null);
                          setNotice({ tone: "ok", text: "Normals rebuilt." });
                        }, 40);
                      }}
                    >
                      Fix normals
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={Boolean(busy)}
                      title="Drop faces that sit entirely on blank border padding. Real surfaces stay."
                      onClick={() => {
                        const id = selected.id;
                        const current = engine;
                        if (!current) return;
                        const abort = new AbortController();
                        const started = Date.now();
                        setNotice(null);
                        setBusy({
                          title: "Trimming empty texture…",
                          detail: "Checking the surface.",
                          progress: 0.02,
                          started,
                          cancel: () => abort.abort(),
                        });
                        void current
                          .trimEmpty(
                            id,
                            (progress) => {
                              if (alive.current) setBusy({ ...progress, started, cancel: () => abort.abort() });
                            },
                            abort.signal,
                          )
                          .then((stats) => {
                            if (!alive.current) return;
                            setBusy(null);
                            if (stats.removed > 0) {
                              setNotice({
                                tone: "ok",
                                text: `Removed ${formatCount(stats.removed)} triangles on empty texture padding.`,
                              });
                            } else if (stats.skipped) {
                              setNotice({
                                tone: "warn",
                                text: "That would delete almost the whole scan, so Kiln left it in place.",
                              });
                            } else if (stats.cutout) {
                              setNotice({
                                tone: "ok",
                                text: "Transparent parts of the texture are now cut out instead of drawn solid.",
                              });
                            } else {
                              setNotice({ tone: "warn", text: "No empty texture padding found on this model." });
                            }
                          })
                          .catch((err) => {
                            if (!alive.current) return;
                            setBusy(null);
                            if (abort.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) {
                              setNotice({ tone: "warn", text: "Trim cancelled." });
                              return;
                            }
                            setNotice({ tone: "error", text: errorText(err) });
                          });
                      }}
                    >
                      <Eraser size={16} />
                      Trim empty
                    </button>
                  </div>
                  <div className="row">
                    <button
                      type="button"
                      className="btn"
                      disabled={Boolean(busy) || selected.locked || selected.triangles <= 0}
                      title="Replace this mesh with points. A photo on the model is baked into the point colors."
                      onClick={() => {
                        const id = selected.id;
                        const current = engine;
                        if (!current) return;
                        const abort = new AbortController();
                        const started = Date.now();
                        setNotice(null);
                        setBusy({
                          title: "Converting to a point cloud…",
                          detail: "Reading the surface.",
                          progress: 0.02,
                          started,
                          cancel: () => abort.abort(),
                        });
                        void current
                          .convertToPointCloud(
                            id,
                            (progress) => {
                              if (alive.current) setBusy({ ...progress, started, cancel: () => abort.abort() });
                            },
                            abort.signal,
                          )
                          .then((result) => {
                            if (!alive.current) return;
                            setBusy(null);
                            if (result.status === "already") {
                              setNotice({ tone: "warn", text: "This model is already a point cloud." });
                              return;
                            }
                            if (result.status === "locked") {
                              setNotice({ tone: "warn", text: "Unlock the model before converting it." });
                              return;
                            }
                            if (result.status !== "ok") {
                              setNotice({ tone: "warn", text: "This model has no triangles to convert." });
                              return;
                            }
                            const drawn =
                              result.source > result.points
                                ? `Drawing ${formatCount(result.points)} of ${formatCount(result.source)} points.`
                                : `${formatCount(result.points)} points.`;
                            setNotice({
                              tone: "ok",
                              text: result.textured
                                ? `Point cloud. ${drawn} The photo stays on the points, and the mesh was replaced.`
                                : `Point cloud. ${drawn} The mesh was replaced. Download GLB or OBJ to save it.`,
                            });
                          })
                          .catch((err) => {
                            if (!alive.current) return;
                            setBusy(null);
                            if (abort.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) {
                              setNotice({ tone: "warn", text: "Point cloud conversion cancelled. The mesh is unchanged." });
                              return;
                            }
                            setNotice({ tone: "error", text: errorText(err) });
                          });
                      }}
                    >
                      <CircleDot size={16} />
                      To point cloud
                    </button>
                  </div>
                  <p className="note">
                    OBJ, GLB, and glTF become points on the surface. The model's photo stays on those points. Duplicate first if you still want the mesh.
                  </p>
                  {snap?.trs ? (
                    <TrsFields
                      id={selected.id}
                      locked={selected.locked}
                      trs={snap.trs}
                      engine={engine}
                    />
                  ) : null}
                  <div className="row">
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={prefs.snapMove}
                        onChange={(event) => updatePrefs({ snapMove: event.target.checked })}
                      />
                      Move snap
                    </label>
                    <label className="field-label">
                      Step
                      <input
                        className="field"
                        type="number"
                        min={0.001}
                        step={0.01}
                        value={prefs.snapMoveStep.toFixed(2)}
                        onChange={(event) => updatePrefs({ snapMoveStep: Number(event.target.value) || 0.1 })}
                        onWheel={(event) => event.currentTarget.blur()}
                      />
                    </label>
                  </div>
                  <div className="row">
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={prefs.snapRotate}
                        onChange={(event) => updatePrefs({ snapRotate: event.target.checked })}
                      />
                      Rotate snap
                    </label>
                    <label className="field-label">
                      Degrees
                      <input
                        className="field"
                        type="number"
                        min={1}
                        step={1}
                        value={prefs.snapRotateStep.toFixed(0)}
                        onChange={(event) => updatePrefs({ snapRotateStep: Number(event.target.value) || 15 })}
                        onWheel={(event) => event.currentTarget.blur()}
                      />
                    </label>
                  </div>
                  <div className="row">
                    <label className="field-label">
                      Longest side
                      <input
                        className="field"
                        type="number"
                        min={0.001}
                        step={0.01}
                        value={meters}
                        onChange={(event) => setMeters(event.target.value)}
                        onWheel={(event) => event.currentTarget.blur()}
                      />
                    </label>
                    <button
                      type="button"
                      className="btn"
                      disabled={selected.locked}
                      onClick={() => engine?.scaleTo(selected.id, Number(meters))}
                    >
                      Apply size
                    </button>
                  </div>
                  <p className="note">The scan’s own size, in the file’s units. Nothing changes until you press Apply size.</p>
                  {selected.warnings.length > 0 ? (
                    <ul className="warn-list">
                      {selected.warnings.map((warning) => (
                        <li key={warning}>{warning}</li>
                      ))}
                    </ul>
                  ) : null}
                </>
              ) : (
                <p className="note">Select a model in the viewport or the list. G moves, R rotates, S scales, F frames, Delete removes.</p>
              )}
            </section>

            <section className="stack">
              <p className="section-label">{prefs.mode === "exporter" ? "3 · Export" : "Export"}</p>
              <label className="field-label">
                Filename
                <input
                  className="field"
                  value={fileBase}
                  onChange={(event) => {
                    setNameDirty(true);
                    setFileBase(event.target.value);
                  }}
                />
              </label>
              <div className="seg" role="group" aria-label="Export format">
                <button type="button" className={clsx(prefs.format === "glb" && "is-on")} onClick={() => updatePrefs({ format: "glb" })}>
                  GLB
                </button>
                <button type="button" className={clsx(prefs.format === "gltf" && "is-on")} onClick={() => updatePrefs({ format: "gltf" })}>
                  glTF
                </button>
              </div>
              <label className="field-label">
                Max texture size
                <select
                  className="select"
                  value={!wide && prefs.maxTexture === 8192 ? 4096 : (prefs.maxTexture ?? "original")}
                  onChange={(event) => {
                    const value = event.target.value;
                    const maxTexture: TextureChoice =
                      value === "original" ? null : value === "8192" ? 8192 : (Number(value) as 1024 | 2048 | 4096);
                    updatePrefs({ maxTexture });
                  }}
                >
                  <option value="1024">1024</option>
                  <option value="2048">2048</option>
                  <option value="4096">4096</option>
                  {wide ? <option value="8192">8192</option> : null}
                  <option value="original">Original</option>
                </select>
              </label>
              {prefs.mode === "exporter" ? (
                <div className="stack">
                  <p className="section-label">AI texture</p>
                  <div className="seg" role="group" aria-label="Upscale factor">
                    <button type="button" className={clsx(upscaleScale === 2 && "is-on")} aria-pressed={upscaleScale === 2} onClick={() => setUpscaleScale(2)}>
                      2×
                    </button>
                    <button type="button" className={clsx(upscaleScale === 4 && "is-on")} aria-pressed={upscaleScale === 4} onClick={() => setUpscaleScale(4)}>
                      4×
                    </button>
                  </div>
                  <div className="seg" role="group" aria-label="Upscale quality">
                    <button
                      type="button"
                      className={clsx(upscaleQuality === "fast" && "is-on")}
                      aria-pressed={upscaleQuality === "fast"}
                      onClick={() => setUpscaleQuality("fast")}
                    >
                      Fast
                    </button>
                    <button
                      type="button"
                      className={clsx(upscaleQuality === "high" && "is-on")}
                      aria-pressed={upscaleQuality === "high"}
                      onClick={() => setUpscaleQuality("high")}
                    >
                      High
                    </button>
                  </div>
                  <button
                    type="button"
                    className="btn btn-block"
                    disabled={Boolean(busy) || !engine || visibleCount === 0}
                    title={phone || desktop ? "Runs the AI model in this app. Large textures may take 10–60 seconds." : "Runs AI upscaling entirely in your browser. Large textures may take 10–60 seconds."}
                    onClick={() => void runEnhance(false)}
                  >
                    <Sparkles size={16} />
                    Enhance texture
                  </button>
                  <p className="note">
                    Enhance runs on every photo already on the model. Download GLB saves those photos inside the file. Nothing here changes until you press Enhance texture.
                  </p>
                  {upscaleNote ? <p className="note">{upscaleNote}</p> : null}
                  {upscaleConfirm ? (
                    <div className="callout">
                      <p>{upscaleConfirm}</p>
                      <div className="row">
                        <button type="button" className="btn" disabled={Boolean(busy)} onClick={() => void runEnhance(true)}>
                          Sharpen anyway
                        </button>
                        <button type="button" className="btn" onClick={() => setUpscaleConfirm(null)}>
                          Skip
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}
              <label className="check">
                <input
                  type="checkbox"
                  checked={prefs.optimize}
                  onChange={(event) => updatePrefs({ optimize: event.target.checked })}
                />
                Optimize for size
              </label>
              <p className="note">Drops the texture cap one step before encoding. Kiln retries smaller sizes automatically if export runs out of memory.</p>
              <label className="check">
                <input type="checkbox" checked={bake} onChange={(event) => setBakeOverride(event.target.checked)} />
                Bake transforms into geometry
              </label>
              {!bakeDefault ? (
                <p className="note">This scene is large. Baking copies every vertex and can crash the tab, so it starts off.</p>
              ) : null}
              <button type="button" className="btn btn-block" disabled={Boolean(busy) || visibleCount === 0} onClick={() => void runScreenshot()}>
                <Camera size={16} />
                Save screenshot
              </button>
              <p className="note">Saves a PNG of this view with a transparent background. Turn the grid off first if you want only the scan.</p>
              <label className="check">
                <input
                  type="checkbox"
                  checked={prefs.screenshot}
                  onChange={(event) => updatePrefs({ screenshot: event.target.checked })}
                />
                Also save a screenshot with the GLB
              </label>
              <button type="button" className="btn btn-primary btn-block" disabled={Boolean(busy) || visibleCount === 0} onClick={() => void runExport("visible")}>
                <Download size={16} />
                Save composition
              </button>
              <p className="note">
                The full scene as {prefs.format.toUpperCase()}: every visible model, in its place, at the texture size above. This is the archive to keep.
              </p>
              {prefs.mode === "composer" ? (
                <>
                  <button type="button" className="btn btn-block" disabled={Boolean(busy) || visibleCount === 0} onClick={() => void runWebExport()}>
                    <Download size={16} />
                    Save web version
                  </button>
                  <p className="note">
                    A separate {fileBase || "scene"}-web.glb for a browser. About 1 million triangles, about 1 million points, textures at 2048. The composition in this view is not changed, and Save composition still writes the full file.
                  </p>
                  {desktop ? (
                    <>
                      <button type="button" className="btn btn-block" disabled={Boolean(busy)} onClick={() => void runDiskDecimate()}>
                        <FolderOpen size={16} />
                        Decimate archive for web
                      </button>
                      <p className="note">
                        Thin a large GLB on disk to about 1 million triangles. The archive is not changed, and those vertices never enter this view.
                      </p>
                    </>
                  ) : null}
                </>
              ) : null}
              <button type="button" className="btn btn-block" disabled={Boolean(busy) || (snap?.models.length ?? 0) === 0} onClick={() => void runSave()}>
                Save scene
              </button>
              {prefs.mode === "composer" ? (
                <button type="button" className="btn btn-block" disabled={Boolean(busy) || visibleCount === 0} onClick={() => void runExport("each")}>
                  Export each model
                </button>
              ) : null}
              <p className="note">
                {prefs.mode === "composer"
                  ? "Save scene keeps this arrangement in the app so you can reopen Kiln and choose Restore. It is not the file. Save composition writes the full file. Save web version writes the smaller one. Export each model does both the in-app save and a separate file for each visible model."
                  : "Save scene keeps this model in the app so you can reopen Kiln and choose Restore. It is not the file. Save composition writes the full file."}
              </p>
              {savedScene ? (
                <div className="callout">
                  <p>
                    Saved {savedWhen(savedScene.savedAt)} · {savedScene.count} {savedScene.count === 1 ? "model" : "models"}.
                    {(snap?.models.length ?? 0) > 0 ? " Restore replaces the models in this view." : ""}
                  </p>
                  <div className="row">
                    <button type="button" className="btn" disabled={Boolean(busy) || !engine} onClick={() => void runRestore()}>
                      Restore
                    </button>
                    <button type="button" className="btn" disabled={Boolean(busy)} onClick={() => void runDiscardSave()}>
                      Discard save
                    </button>
                  </div>
                </div>
              ) : null}
              <p className="callout">
                <strong>OBJ keeps the photos beside it.</strong> The MTL points at a PNG for each photo currently on the model, including enhanced ones. Save them in the same folder as the OBJ.
              </p>
              <button type="button" className="btn btn-block" disabled={Boolean(busy) || visibleCount === 0} onClick={() => void runExport("obj")}>
                Download OBJ + MTL
              </button>
            </section>
          </div>
        </aside>
        </div>
      </div>

      {diagOpen ? (
        <section className="drawer" aria-label="Diagnostics">
          <div className="drawer-grid">
            <div className="row">
              <p className="section-label">Session</p>
              <span className="model-meta">
                {snap?.models.length ?? 0} in view · {amountLabel(snap?.triangles ?? 0, snap?.points ?? 0)} · ~
                {formatBytes(snap?.memoryBytes ?? 0)} · {snap?.geometries ?? 0} geometries · {snap?.textures ?? 0} textures
              </span>
            </div>
            <div className="row">
              <label className="check">
                <input type="checkbox" checked={prefs.autoGround} onChange={(event) => updatePrefs({ autoGround: event.target.checked, autoCenter: event.target.checked ? false : prefs.autoCenter })} />
                Ground on load
              </label>
              <label className="check">
                <input type="checkbox" checked={prefs.autoCenter} onChange={(event) => updatePrefs({ autoCenter: event.target.checked, autoGround: event.target.checked ? false : prefs.autoGround })} />
                Center on load
              </label>
              <label className="check">
                <input type="checkbox" checked={prefs.lowMemory} onChange={(event) => updatePrefs({ lowMemory: event.target.checked })} />
                Low-memory load
              </label>
              <label className="check">
                <input type="checkbox" checked={prefs.doubleSide} onChange={(event) => updatePrefs({ doubleSide: event.target.checked })} />
                Show backfaces
              </label>
              <label className="field-label">
                Viewport
                <select className="select" value={String(prefs.dpr)} onChange={(event) => updatePrefs({ dpr: Number(event.target.value) })}>
                  <option value="1">Performance</option>
                  <option value="1.5">Balanced</option>
                  <option value="2">Sharp</option>
                </select>
              </label>
            </div>
            <p className="note">
              Coordinates stay lined up with each other. If a scan is georeferenced far from the origin, Kiln shifts it onto a shared anchor so the view stays sharp. Ground or center still drops that model on the origin. Trim empty drops a face only when every sample sits on blank border padding. A flat real surface, an untextured material, and any face that shares a corner with a kept surface stay. Low-memory mode resizes textures to 1024 after they decode. Turns and zooms draw at the performance size, then sharpen when you let go.
            </p>
            {lastError ? (
              <p className="callout callout-danger">
                <strong>Last error.</strong> {lastError}
              </p>
            ) : (
              <p className="note">No errors this session.</p>
            )}
            <ul className="keys">
              <li><kbd>G</kbd> move · <kbd>R</kbd> rotate · <kbd>S</kbd> scale</li>
              <li><kbd>F</kbd> frame · <kbd>H</kbd> hide · <kbd>Del</kbd> remove · <kbd>Ctrl+D</kbd> duplicate · <kbd>Esc</kbd> deselect, or leave full screen</li>
            </ul>
          </div>
        </section>
      ) : null}

      <footer className="footer">
        <span>
          {snap?.models.length ?? 0} models · {amountLabel(snap?.triangles ?? 0, snap?.points ?? 0)} · ~{formatBytes(snap?.memoryBytes ?? 0)}
        </span>
        <span>{prefs.mode === "exporter" ? "Single model" : "Scene"} · {visibleCount} visible</span>
      </footer>
    </div>
  );
}

function amountLabel(triangles: number, points = 0) {
  if (triangles > 0 && points > 0) return `${formatCount(triangles)} triangles · ${formatCount(points)} points`;
  if (points > 0) return `${formatCount(points)} points`;
  return `${formatCount(triangles)} triangles`;
}

function Viewport({ engine }: { engine: StudioEngine }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    engine.mount(canvas);
    const parent = canvas.parentElement;
    const observer = new ResizeObserver(() => engine.resize());
    if (parent) observer.observe(parent);
    return () => {
      observer.disconnect();
      engine.unmountRenderer();
    };
  }, [engine]);
  return <canvas ref={ref} className="viewport-canvas" aria-label="3D viewport" />;
}

function ModeButton({
  mode,
  current,
  icon,
  label,
  hint,
  engine,
}: {
  mode: TransformMode;
  current: TransformMode | undefined;
  icon: ReactNode;
  label: string;
  hint: string;
  engine: StudioEngine | null;
}) {
  return (
    <button type="button" className={clsx(current === mode && "is-on")} aria-label={label} title={`${label} (${hint})`} onClick={() => engine?.setTransformMode(mode)}>
      {icon}
      <span className="btn-text">{label}</span>
    </button>
  );
}

function ModelCard({
  model,
  selected,
  disabled,
  onSelect,
  onRename,
  onVisible,
  onLock,
  onDelete,
}: {
  model: ModelMeta;
  selected: boolean;
  disabled: boolean;
  onSelect: () => void;
  onRename: (name: string) => void;
  onVisible: (visible: boolean) => void;
  onLock: (locked: boolean) => void;
  onDelete: () => void;
}) {
  return (
    <article className={clsx("model-card", selected && "is-selected")}>
      <button type="button" className="swatch" style={{ background: model.swatch }} aria-label={`Select ${model.name}`} onClick={onSelect} />
      <div className="model-main">
        <input className="field" value={model.name} aria-label={`Name ${model.name}`} onFocus={onSelect} onChange={(event) => onRename(event.target.value)} />
        <div className="model-meta">
          {model.folder} · {amountLabel(model.triangles, model.points)} · {formatBytes(model.bytes)}
        </div>
        <div className="row">
          <button type="button" className="icon-btn" aria-label={model.visible ? "Hide model" : "Show model"} disabled={disabled} onClick={() => onVisible(!model.visible)}>
            {model.visible ? <Eye size={16} /> : <EyeOff size={16} />}
          </button>
          <button type="button" className="icon-btn" aria-label={model.locked ? "Unlock transform" : "Lock transform"} disabled={disabled} onClick={() => onLock(!model.locked)}>
            {model.locked ? <Lock size={16} /> : <Unlock size={16} />}
          </button>
          <button type="button" className="icon-btn" aria-label="Delete model" disabled={disabled} onClick={onDelete}>
            <Trash2 size={16} />
          </button>
        </div>
      </div>
    </article>
  );
}

function TrsFields({
  id,
  locked,
  trs,
  engine,
}: {
  id: string;
  locked: boolean;
  trs: NonNullable<Snapshot["trs"]>;
  engine: StudioEngine | null;
}) {
  const fields: Array<{ label: string; values: [number, number, number]; apply: (next: [number, number, number]) => void }> = [
    { label: "Position", values: trs.position, apply: (next) => engine?.setPosition(id, next[0], next[1], next[2]) },
    { label: "Rotation", values: trs.rotation, apply: (next) => engine?.setRotation(id, next[0], next[1], next[2]) },
    { label: "Scale", values: trs.scale, apply: (next) => engine?.setScale(id, next[0], next[1], next[2]) },
  ];
  return (
    <div className="stack">
      {fields.map((field) => (
        <div key={field.label}>
          <p className="section-label">{field.label}</p>
          <div className="axes">
            {(["X", "Y", "Z"] as const).map((axis, index) => (
              <label key={axis} className="field-label">
                {axis}
                <input
                  className="field"
                  type="number"
                  step={field.label === "Rotation" ? 1 : 0.01}
                  disabled={locked}
                  value={field.values[index].toFixed(field.label === "Rotation" ? 1 : 3)}
                  onChange={(event) => {
                    const entered = Number(event.target.value);
                    if (field.label === "Scale") {
                      const current = field.values[index];
                      if (!Number.isFinite(entered) || entered === 0 || !Number.isFinite(current) || current === 0) return;
                      const factor = entered / current;
                      field.apply([field.values[0] * factor, field.values[1] * factor, field.values[2] * factor]);
                      return;
                    }
                    const next = [...field.values] as [number, number, number];
                    next[index] = entered;
                    field.apply(next);
                  }}
                  onWheel={(event) => event.currentTarget.blur()}
                />
              </label>
            ))}
          </div>
          {field.label === "Scale" ? <p className="note">X, Y, and Z change together, so the proportions stay the same.</p> : null}
        </div>
      ))}
    </div>
  );
}

function BusyOverlay({ busy }: { busy: Busy }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 400);
    return () => window.clearInterval(id);
  }, []);
  const seconds = Math.max(0, Math.round((now - busy.started) / 1000));
  const progress = busy.progress;
  return (
    <div className="overlay" role="status" aria-live="polite">
      <div className="overlay-card">
        <h2>{busy.title}</h2>
        <p className="note">{busy.detail || "Working…"} · {seconds}s</p>
        <div
          className={clsx("bar", progress == null && "is-busy")}
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progress == null ? undefined : Math.round(progress * 100)}
        >
          <span style={{ width: progress == null ? undefined : `${Math.round(progress * 100)}%` }} />
        </div>
        {busy.cancel ? (
          <button type="button" className="btn btn-block" onClick={busy.cancel}>
            Cancel
          </button>
        ) : null}
      </div>
    </div>
  );
}

function savedWhen(stamp: number) {
  return new Date(stamp).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function delay(ms: number) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}
