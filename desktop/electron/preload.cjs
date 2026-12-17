const { contextBridge, ipcRenderer, webUtils } = require("electron");

function pathForFile(file) {
  try {
    return webUtils.getPathForFile(file) || "";
  } catch {
    return "";
  }
}

ipcRenderer.on("kiln-os-drop", (_event, paths) => {
  window.postMessage({ source: "kiln-os-drop", paths }, "*");
});

contextBridge.exposeInMainWorld("kiln", {
  desktop: true,
  openFolder: () => ipcRenderer.invoke("kiln-open-folder"),
  openFiles: () => ipcRenderer.invoke("kiln-open-files"),
  pathForFile,
  openDropped: (paths) => ipcRenderer.invoke("kiln-open-dropped", paths),
  saveBytes: (filename, bytes) => ipcRenderer.invoke("kiln-save", filename, bytes),
  saveBeside: (directory, filename, bytes) => ipcRenderer.invoke("kiln-save-beside", directory, filename, bytes),
  decimateArchive: () => ipcRenderer.invoke("kiln-decimate-archive"),
  onDecimateProgress: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("kiln-decimate-progress", listener);
    return () => ipcRenderer.removeListener("kiln-decimate-progress", listener);
  },
});
