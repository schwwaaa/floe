// The bridge between the controls page and Electron's main process.
//
// Tauri gave app.js `window.__TAURI__.core.invoke(command, args)`, which
// resolves with the command's value or rejects with its error string.
// This exposes the same thing as `window.native.invoke`, so app.js only
// changes one line.
//
// Why a preload at all: the page runs with contextIsolation and sandbox on,
// so it has no Node.js and no direct access to Electron. This file is the
// only door, and it only lets `invoke` through (main.js then only accepts
// the command names in its list — the Electron version of Tauri's
// generate_handler![...]).

"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("native", {
  invoke: async (command, args = {}) => {
    const r = await ipcRenderer.invoke("invoke", { command, args });
    if (!r.ok) throw r.error; // a plain string, like Tauri's Err(String)
    return r.value;
  },
});
