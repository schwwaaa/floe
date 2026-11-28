// Preload for the renderer window: the bridge between src/renderer/renderer.js
// and electron/main.js. It plays the part of the Rust app's RendererHandle:
//
//   main.js → renderer   render commands (Tauri: handle.send(RenderCommand))
//   renderer → main.js   RendererInfo every 500 ms (Tauri: the shared RwLock)
//
// Plus the shaders: the page can't read files (sandbox), so main.js reads
// the three .wgsl files and hands their text over.

"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("rendererHost", {
  getShaders: () => ipcRenderer.invoke("renderer:shaders"),
  onCommand: (callback) => ipcRenderer.on("renderer:command", (_event, cmd) => callback(cmd)),
  ready: (info) => ipcRenderer.send("renderer:ready", info),
  info: (info) => ipcRenderer.send("renderer:info", info),
  fatal: (error) => ipcRenderer.send("renderer:fatal", error),
});
