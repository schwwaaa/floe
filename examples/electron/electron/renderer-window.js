// The renderer window — the Electron version of Tauri's start_renderer() and
// the #[tauri::command] functions that fed it.
//
//   Tauri                                   Here
//   ──────────────────────────────────────  ──────────────────────────────────
//   WindowBuilder::new(app, "renderer")     new BrowserWindow(...) → src/renderer/
//   renderer::start(window) → RendererHandle  the page starts, sends "ready"
//   handle.send(RenderCommand::SetParam(..))  webContents.send("renderer:command", …)
//   handle.info()                           the latest "renderer:info" (every 500 ms)
//   window.set_fullscreen(...)              BrowserWindow.setFullScreen(...)
//
// The command validation is in render-commands.js (same rules and error
// text as the Tauri main.rs).

"use strict";

const { BrowserWindow, ipcMain } = require("electron");
const path = require("node:path");
const fs = require("node:fs");

const SRC = path.join(__dirname, "..", "src", "renderer");

const { toRenderCommand } = require("./render-commands");

// One set of IPC handlers for the renderer window, registered once.
let current = null;
ipcMain.handle("renderer:shaders", (event) => {
  if (!current || event.sender !== current.win.webContents) return null;
  const read = (f) => fs.readFileSync(path.join(SRC, "shaders", f), "utf8");
  return { volume: read("volume.wgsl"), render: read("render.wgsl"), present: read("present.wgsl") };
});
ipcMain.on("renderer:ready", (event, info) => { if (current && event.sender === current.win.webContents) current.onReady(info); });
ipcMain.on("renderer:info", (event, info) => { if (current && event.sender === current.win.webContents) current.latestInfo = info; });
ipcMain.on("renderer:fatal", (event, error) => { if (current && event.sender === current.win.webContents) current.onFatal(error); });

class RendererWindow {
  constructor() {
    this.latestInfo = null;
    this.exitReason = null;
    this.win = new BrowserWindow({
      title: "Junkpile wgpu Voxel Feedback Volume · Renderer",
      width: 1280, height: 720, minWidth: 480, minHeight: 270,
      resizable: true, backgroundColor: "#000000",
      webPreferences: {
        preload: path.join(__dirname, "renderer-preload.js"),
        contextIsolation: true, sandbox: true, nodeIntegration: false,
        // Keep rendering at full rate when this window isn't focused (the
        // output window on a projector usually isn't).
        backgroundThrottling: false,
      },
    });
    this.win.removeMenu();
    this.win.on("page-title-updated", (e) => e.preventDefault());
    this.win.webContents.on("will-navigate", (e) => e.preventDefault());
    this.win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

    current = this;
    this.ready = new Promise((resolve, reject) => {
      this.onReady = (info) => { this.latestInfo = info; resolve(); };
      this.onFatal = (error) => { this.exitReason = error; reject(error); this.win.close(); };
      this.win.webContents.on("render-process-gone", (_e, d) => {
        this.exitReason = `The renderer stopped (${d.reason}).`;
        reject(this.exitReason);
      });
      this.win.on("closed", () => {
        if (!this.exitReason) this.exitReason = "The renderer window was closed.";
        reject(this.exitReason);
        if (current === this) current = null;
      });
    });
    this.ready.catch(() => {});
    this.win.loadFile(path.join(SRC, "index.html"));
  }

  get running() {
    return !this.win.isDestroyed() && !this.exitReason;
  }

  /** A Tauri renderer command: validate, then hand it to the page. */
  call(cmd, args = {}) {
    if (!this.running) throw this.exitReason || "The renderer isn't running.";
    if (cmd === "toggle_renderer_fullscreen") {
      const next = !this.win.isFullScreen();
      this.win.setFullScreen(next);
      return next;
    }
    this.win.webContents.send("renderer:command", toRenderCommand(cmd, args));
    return null;
  }

  /** get_renderer_info: the latest copy the page sent. */
  info() {
    if (!this.running) throw this.exitReason || "The renderer isn't running.";
    return this.latestInfo;
  }

  stop() {
    if (!this.win.isDestroyed()) this.win.destroy();
  }
}

module.exports = { RendererWindow };
