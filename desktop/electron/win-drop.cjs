const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const koffi = require("koffi");

const WM_DROPFILES = 0x0233;
const WM_COPYDATA = 0x004a;
const WM_COPYGLOBALDATA = 0x0049;
const GWLP_WNDPROC = -4;
const WH_GETMESSAGE = 3;
const WH_CALLWNDPROC = 4;
const MSGFLT_ALLOW = 1;

const user32 = koffi.load("user32.dll");
const shell32 = koffi.load("shell32.dll");
const ole32 = koffi.load("ole32.dll");
const kernel32 = koffi.load("kernel32.dll");

const WndProc = koffi.proto("intptr __stdcall WndProc(void *hwnd, uint32 msg, uintptr wParam, intptr lParam)");
const EnumChildProc = koffi.proto("int32 __stdcall EnumChildProc(void *hwnd, intptr lParam)");
const GetMsgProc = koffi.proto("intptr __stdcall GetMsgProc(int32 code, uintptr wParam, intptr lParam)");
const MSG = koffi.struct({
  hwnd: "void *",
  message: "uint32",
  wParam: "uintptr",
  lParam: "intptr",
  time: "uint32",
  x: "int32",
  y: "int32",
});
const CWPSTRUCT = koffi.struct({
  lParam: "intptr",
  wParam: "uintptr",
  message: "uint32",
  hwnd: "void *",
});

const EnumChildWindows = user32.func("int32 __stdcall EnumChildWindows(void *parent, EnumChildProc *cb, intptr lParam)");
const SetWindowLongPtrW = user32.func("intptr __stdcall SetWindowLongPtrW(void *hwnd, int32 index, WndProc *next)");
const CallWindowProcW = user32.func("intptr __stdcall CallWindowProcW(intptr prev, void *hwnd, uint32 msg, uintptr wParam, intptr lParam)");
const SetWindowsHookExW = user32.func("void * __stdcall SetWindowsHookExW(int32 idHook, GetMsgProc *proc, void *mod, uint32 threadId)");
const CallNextHookEx = user32.func("intptr __stdcall CallNextHookEx(void *hook, int32 code, uintptr wParam, intptr lParam)");
const ChangeWindowMessageFilter = user32.func("int32 __stdcall ChangeWindowMessageFilter(uint32 message, uint32 flag)");
const ChangeWindowMessageFilterEx = user32.func("int32 __stdcall ChangeWindowMessageFilterEx(void *hwnd, uint32 message, uint32 action, void *info)");
const DragAcceptFiles = shell32.func("void __stdcall DragAcceptFiles(void *hwnd, int32 accept)");
const DragQueryFileW = shell32.func("uint32 __stdcall DragQueryFileW(uintptr drop, uint32 index, void *name, uint32 cch)");
const DragFinish = shell32.func("void __stdcall DragFinish(uintptr drop)");
const RevokeDragDrop = ole32.func("int32 __stdcall RevokeDragDrop(void *hwnd)");
const OleInitialize = ole32.func("int32 __stdcall OleInitialize(void *reserved)");
const GetCurrentThreadId = kernel32.func("uint32 __stdcall GetCurrentThreadId()");
const GetLastError = kernel32.func("uint32 __stdcall GetLastError()");

const previous = new Map();
const seen = new Set();
const finished = new Set();
const alive = [];
let proc = null;
let active = null;
let hooked = false;
let scanTimer = null;
let getHook = null;
let callHook = null;

function note(line) {
  try {
    fs.appendFileSync(path.join(os.tmpdir(), "kiln-drop.log"), `${new Date().toISOString()} ${line}\n`);
  } catch {
    // The drop log is diagnostic only.
  }
}

function allowMessages(hwnd) {
  for (const message of [WM_DROPFILES, WM_COPYDATA, WM_COPYGLOBALDATA]) {
    try {
      ChangeWindowMessageFilter(message, MSGFLT_ALLOW);
      if (hwnd) ChangeWindowMessageFilterEx(hwnd, message, MSGFLT_ALLOW, null);
    } catch (err) {
      note(String(err && err.message ? err.message : err));
    }
  }
}

function ensureProc() {
  if (proc) return proc;
  proc = koffi.register((hwnd, msg, wParam, lParam) => {
    if (msg === WM_DROPFILES) {
      note("wndproc drop");
      setImmediate(() => publish(take(wParam), true));
      return 0;
    }
    const prev = previous.get(koffi.address(hwnd).toString());
    if (!prev) return 0;
    return CallWindowProcW(prev, hwnd, msg, wParam, lParam);
  }, koffi.pointer(WndProc));
  alive.push(proc);
  return proc;
}

function watchMessage(message, wParam) {
  if (message !== WM_DROPFILES) return;
  note("hook drop");
  const drop = wParam;
  setImmediate(() => publish(take(drop), true));
}

function installHooks() {
  if (getHook) return;
  const onGet = koffi.register((code, wParam, lParam) => {
    try {
      if (code >= 0 && lParam) {
        const msg = koffi.decode(lParam, MSG);
        if (msg) watchMessage(msg.message, msg.wParam);
      }
    } catch (err) {
      note(String(err && err.message ? err.message : err));
    }
    return CallNextHookEx(getHook, code, wParam, lParam);
  }, koffi.pointer(GetMsgProc));
  const onCall = koffi.register((code, wParam, lParam) => {
    try {
      if (code >= 0 && lParam) {
        const msg = koffi.decode(lParam, CWPSTRUCT);
        if (msg) watchMessage(msg.message, msg.wParam);
      }
    } catch (err) {
      note(String(err && err.message ? err.message : err));
    }
    return CallNextHookEx(callHook, code, wParam, lParam);
  }, koffi.pointer(GetMsgProc));
  alive.push(onGet, onCall);
  const tid = GetCurrentThreadId();
  getHook = SetWindowsHookExW(WH_GETMESSAGE, onGet, null, tid);
  callHook = SetWindowsHookExW(WH_CALLWNDPROC, onCall, null, tid);
  note(`hooks get=${getHook ? "ok" : "fail"} call=${callHook ? "ok" : "fail"} tid=${tid} err=${GetLastError()}`);
}

function readPaths(drop) {
  const count = DragQueryFileW(drop, 0xffffffff, null, 0);
  note(`query count=${count}`);
  if (!count || count > 800) return [];
  const paths = [];
  for (let index = 0; index < count; index += 1) {
    const chars = DragQueryFileW(drop, index, null, 0);
    if (!chars || chars > 32768) continue;
    const buf = Buffer.alloc((chars + 1) * 2);
    DragQueryFileW(drop, index, buf, chars + 1);
    const filePath = buf.toString("utf16le").replace(/\u0000+$/g, "");
    if (filePath) paths.push(filePath);
  }
  return paths;
}

function take(drop) {
  const id = String(drop);
  if (!drop || finished.has(id)) return [];
  finished.add(id);
  try {
    return readPaths(drop);
  } finally {
    try {
      DragFinish(drop);
    } catch {
      // The drop was already released.
    }
  }
}

function publish(paths, sawDrop) {
  const win = active;
  note(`publish ${paths.length} saw=${sawDrop ? 1 : 0}`);
  if (!win || win.isDestroyed()) return;
  if (paths.length === 0) {
    if (!sawDrop) return;
    const detail = JSON.stringify({
      paths: [],
      fileCount: 1,
      error: "Kiln saw the drop but Windows did not share the file path. Use Open folder.",
    });
    win.webContents.executeJavaScript(`window.dispatchEvent(new CustomEvent("kiln-native-drop",{detail:${detail}}))`).catch(() => {});
    return;
  }
  const detail = JSON.stringify({ paths, fileCount: paths.length });
  win.webContents.send("kiln-os-drop", paths);
  win.webContents
    .executeJavaScript(`window.dispatchEvent(new CustomEvent("kiln-native-drop",{detail:${detail}}))`)
    .catch((err) => note(String(err && err.message ? err.message : err)));
}

function claim(hwnd) {
  const key = koffi.address(hwnd).toString();
  allowMessages(hwnd);
  if (!seen.has(key)) {
    const prev = SetWindowLongPtrW(hwnd, GWLP_WNDPROC, ensureProc());
    if (prev) {
      previous.set(key, prev);
      seen.add(key);
      note(`subclass ok ${key}`);
    } else {
      note(`subclass failed ${key} error=${GetLastError()}`);
    }
    try {
      RevokeDragDrop(hwnd);
    } catch {
      // This window was not an OLE drop target.
    }
  }
  DragAcceptFiles(hwnd, 1);
}

function acceptTree(win) {
  const top = koffi.decode(win.getNativeWindowHandle(), "void *");
  claim(top);
  const enumerator = koffi.register((hwnd) => {
    claim(hwnd);
    return 1;
  }, koffi.pointer(EnumChildProc));
  try {
    EnumChildWindows(top, enumerator, 0);
  } finally {
    koffi.unregister(enumerator);
  }
}

function attachWindowsFileDrop(win) {
  if (process.platform !== "win32" || win.isDestroyed()) return;
  active = win;
  try {
    OleInitialize(null);
  } catch {
    // Already initialized on this thread.
  }
  allowMessages(null);
  installHooks();
  acceptTree(win);
  if (!hooked) {
    hooked = true;
    win.hookWindowMessage(WM_DROPFILES, (wParam) => {
      const drop = koffi.decode(wParam, "uintptr");
      note("electron hook drop");
      setImmediate(() => publish(take(drop), true));
    });
  }
  if (!scanTimer) {
    let ticks = 0;
    scanTimer = setInterval(() => {
      ticks += 1;
      if (!active || active.isDestroyed() || ticks > 40) {
        clearInterval(scanTimer);
        scanTimer = null;
        return;
      }
      try {
        acceptTree(active);
      } catch (err) {
        note(String(err && err.message ? err.message : err));
      }
    }, 1500);
  }
}

module.exports = { attachWindowsFileDrop };
