const { app, BrowserWindow, dialog, ipcMain, net, protocol } = require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { fileURLToPath, pathToFileURL } = require("node:url");
const pkg = require("../package.json");

app.commandLine.appendSwitch("js-flags", "--max-old-space-size=8192");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("ignore-gpu-blocklist");

protocol.registerSchemesAsPrivileged([
  {
    scheme: "kiln",
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
  },
  {
    scheme: "kiln-app",
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
  },
]);

const KEEP = new Set(["obj", "mtl", "glb", "gltf", "ply", "bin", "png", "jpg", "jpeg", "webp", "tif", "tiff"]);
const MAX_FILES = 800;
let decimateJob = null;
let allowedRoot = "";
let rendererRoot = "";

function workerPath() {
  const packed = path.join(__dirname, "decimate-worker.cjs");
  const unpacked = packed.replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
  return fs.existsSync(unpacked) ? unpacked : packed;
}

function runDecimate(sender, input, output) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--max-old-space-size=8192", workerPath(), input, output, "1000000"], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    decimateJob = child;
    let stderr = "";
    let pending = "";
    let result = null;
    child.stdout.on("data", (chunk) => {
      pending += chunk.toString();
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.startsWith("KILN ")) continue;
        let payload;
        try {
          payload = JSON.parse(line.slice(5));
        } catch {
          continue;
        }
        if (payload.done === true || payload.done === false) result = payload;
        else sender.send("kiln-decimate-progress", payload);
      }
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", (err) => {
      decimateJob = null;
      reject(err);
    });
    child.on("close", (code) => {
      decimateJob = null;
      if (result?.done) resolve(result);
      else reject(new Error(result?.error || stderr.trim() || `Decimation stopped (${code ?? "unknown"}).`));
    });
  });
}

function insideRoot(filePath) {
  if (!allowedRoot) return false;
  const relative = path.relative(allowedRoot, filePath);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function toPick(real, root) {
  return {
    name: path.basename(real),
    relativePath: path.relative(root, real).split(path.sep).join("/"),
    url: `kiln://local/?p=${encodeURIComponent(real)}`,
  };
}

async function walkKeep(dir, root, found) {
  const entries = await fs.promises.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (found.length >= MAX_FILES) {
      throw new Error("That folder has more than 800 model files. Open one scan folder at a time.");
    }
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await walkKeep(abs, root, found);
      continue;
    }
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).slice(1).toLowerCase();
    if (!KEEP.has(ext)) continue;
    const real = await fs.promises.realpath(abs);
    const relative = path.relative(root, real);
    if (relative.startsWith("..") || path.isAbsolute(relative)) continue;
    found.push(toPick(real, root));
  }
}

async function collect(root) {
  const base = await fs.promises.realpath(root);
  const found = [];
  await walkKeep(base, base, found);
  allowedRoot = base;
  return found;
}

function commonDirectory(dirs) {
  const split = dirs.map((dir) => path.resolve(dir).split(path.sep));
  const first = split[0] ?? [];
  let count = 0;
  while (count < first.length && split.every((parts) => parts[count] === first[count])) count += 1;
  if (count === 0) return path.parse(path.resolve(dirs[0] || ".")).root;
  return first.slice(0, count).join(path.sep) || path.parse(path.resolve(dirs[0])).root;
}

async function openDropped(inputPaths) {
  if (!Array.isArray(inputPaths)) return null;
  const raw = inputPaths.filter((item) => typeof item === "string" && item).slice(0, MAX_FILES);
  if (raw.length === 0) return null;
  const dirs = [];
  const files = [];
  for (const item of raw) {
    let real = "";
    try {
      real = await fs.promises.realpath(item);
    } catch {
      continue;
    }
    const stat = await fs.promises.stat(real);
    if (stat.isDirectory()) dirs.push(real);
    else if (stat.isFile()) files.push(real);
  }
  if (dirs.length === 0 && files.length === 0) return null;
  const anchors = dirs.length > 0 && files.length === 0 ? dirs : [...dirs, ...files.map((file) => path.dirname(file))];
  const shared = await fs.promises.realpath(commonDirectory(anchors));
  const base = dirs.length === 1 && files.length === 0 ? dirs[0] : shared;
  allowedRoot = base;
  const found = [];
  const seen = new Set();
  const add = (pick) => {
    if (seen.has(pick.url) || found.length >= MAX_FILES) return;
    seen.add(pick.url);
    found.push(pick);
  };
  for (const dir of dirs) await walkKeep(dir, base, found);
  for (const item of found) seen.add(item.url);
  for (const file of files) {
    const ext = path.extname(file).slice(1).toLowerCase();
    if (!KEEP.has(ext) || !insideRoot(file)) continue;
    add(toPick(file, base));
  }
  if (found.length > MAX_FILES) {
    throw new Error("That drop has more than 800 model files. Drop one scan folder at a time.");
  }
  if (found.length === 0) throw new Error("No model in that drop. Include an OBJ, PLY, GLB, or glTF.");
  return found;
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: "#0c0e12",
    autoHideMenuBar: true,
    title: `Kiln ${pkg.version}`,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event) => {
    const target = event.url;
    if (target.startsWith("file:")) {
      try {
        const filePath = fileURLToPath(target);
        const relative = path.relative(rendererRoot, filePath);
        if (relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))) return;
      } catch {
        // Fall through and block the navigation.
      }
    }
    event.preventDefault();
  });
  win.loadFile(path.join(rendererRoot, "index.html"));
  const armDrop = () => {
    try {
      require("./win-drop.cjs").attachWindowsFileDrop(win);
    } catch (err) {
      console.error(err);
    }
  };
  win.once("ready-to-show", armDrop);
  win.webContents.on("did-finish-load", armDrop);
  setTimeout(armDrop, 400);
  setTimeout(armDrop, 1500);
}

const APP_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".bin": "application/octet-stream",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

function appFile(request) {
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS" },
    });
  }
  let pathname = "/";
  try {
    pathname = decodeURIComponent(new URL(request.url).pathname);
  } catch {
    return new Response("Not allowed", { status: 400 });
  }
  const relative = pathname.replace(/^\/+/, "") || "index.html";
  const file = path.resolve(rendererRoot, relative);
  const fromRoot = path.relative(rendererRoot, file);
  if (fromRoot.startsWith("..") || path.isAbsolute(fromRoot)) return new Response("Not allowed", { status: 403 });
  let body;
  try {
    body = fs.readFileSync(file);
  } catch {
    return new Response("Not found", { status: 404 });
  }
  const type = APP_TYPES[path.extname(file).toLowerCase()] || "application/octet-stream";
  return new Response(body, {
    headers: {
      "Content-Type": type,
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    },
  });
}

app.whenReady().then(() => {
  rendererRoot = path.resolve(__dirname, "..", "renderer");
  protocol.handle("kiln-app", (request) => appFile(request));

  protocol.handle("kiln", (request) => {
    let filePath = "";
    try {
      filePath = new URL(request.url).searchParams.get("p") ?? "";
    } catch {
      filePath = "";
    }
    if (!filePath || !insideRoot(filePath)) return new Response("Not allowed", { status: 403 });
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS" },
      });
    }
    return net.fetch(pathToFileURL(filePath).href).then((response) => {
      const headers = new Headers(response.headers);
      headers.set("Access-Control-Allow-Origin", "*");
      return new Response(response.body, { status: response.status, headers });
    });
  });

  ipcMain.handle("kiln-open-folder", async () => {
    const result = await dialog.showOpenDialog({
      title: "Open a scan folder",
      properties: ["openDirectory"],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    return collect(result.filePaths[0]);
  });

  ipcMain.handle("kiln-open-dropped", async (_event, paths) => openDropped(paths));

  ipcMain.handle("kiln-open-files", async () => {
    const result = await dialog.showOpenDialog({
      title: "Add scans",
      properties: ["openFile", "multiSelections"],
      filters: [{ name: "Scans", extensions: [...KEEP] }],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    const parent = path.dirname(result.filePaths[0]);
    allowedRoot = await fs.promises.realpath(parent);
    const picked = [];
    for (const filePath of result.filePaths) {
      const real = await fs.promises.realpath(filePath);
      if (!insideRoot(real)) continue;
      picked.push({
        name: path.basename(real),
        relativePath: path.basename(real),
        url: `kiln://local/?p=${encodeURIComponent(real)}`,
      });
    }
    return picked;
  });

  ipcMain.handle("kiln-decimate-archive", async (event) => {
    if (decimateJob) throw new Error("A decimation is already running.");
    const win = BrowserWindow.fromWebContents(event.sender);
    const open = await dialog.showOpenDialog(win ?? undefined, {
      title: "Archive GLB to thin",
      properties: ["openFile"],
      filters: [{ name: "GLB", extensions: ["glb"] }],
    });
    if (open.canceled || !open.filePaths[0]) return null;
    const source = open.filePaths[0];
    const suggested = `${path.basename(source, path.extname(source))}-web.glb`;
    const save = await dialog.showSaveDialog(win ?? undefined, {
      title: "Save the web GLB",
      defaultPath: path.join(path.dirname(source), suggested),
      filters: [{ name: "GLB", extensions: ["glb"] }],
    });
    if (save.canceled || !save.filePath) return null;
    const output = save.filePath.toLowerCase().endsWith(".glb") ? save.filePath : `${save.filePath}.glb`;
    if (path.resolve(output) === path.resolve(source)) {
      throw new Error("Choose a new file name. The archive itself is left unchanged.");
    }
    return runDecimate(event.sender, source, output);
  });

  let lastSaveDir = "";
  ipcMain.handle("kiln-save", async (event, filename, bytes) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const safeName = path.basename(String(filename || "kiln-scene.glb")).replace(/[<>:"|?*\u0000-\u001f]/g, "_");
    const result = await dialog.showSaveDialog(win ?? undefined, {
      title: "Save",
      defaultPath: safeName,
    });
    if (result.canceled || !result.filePath) return null;
    const data = Buffer.from(bytes);
    await fs.promises.writeFile(result.filePath, data);
    lastSaveDir = path.dirname(result.filePath);
    return result.filePath;
  });

  ipcMain.handle("kiln-save-beside", async (_event, directory, filename, bytes) => {
    const dir = path.resolve(String(directory || ""));
    if (!lastSaveDir || dir.toLowerCase() !== path.resolve(lastSaveDir).toLowerCase()) return null;
    const safeName = path.basename(String(filename || "")).replace(/[<>:"|?*\u0000-\u001f]/g, "_");
    if (!safeName || safeName === "." || safeName === "..") return null;
    const target = path.join(dir, safeName);
    await fs.promises.writeFile(target, Buffer.from(bytes));
    return target;
  });

  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
