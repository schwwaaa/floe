// Electron main process — the Electron version of src-tauri/src/main.rs.
//
// Tauri app                                 This file
// ─────────────────────────────────────────  ─────────────────────────────────
// "controls" webview window (tauri.conf)     createControlsWindow()
// native "renderer" window + wgpu            the renderer window (src/renderer/, WebGPU)
// start_renderer()                           startRenderer()
// #[tauri::command] fns + generate_handler!  COMMANDS below
// setup(): licensed? start renderer,         app.whenReady() block at the bottom
//          then recheck in the background
// app_data_dir()                             app.getPath("userData") (the package uses it)
//
// Licensing comes from the electron-polar-license-package package, configured with
// electron/license-config.js.
//
// The licensing behavior is identical: a licensed computer starts the
// renderer immediately with no network call, the launch re-check runs in the
// background afterwards, and a revocation only shows the License required
// window at the NEXT launch.

"use strict";

const { app, BrowserWindow, ipcMain, Menu } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const { setupPolarLicense } = require("electron-polar-license-package");
const config = require("./license-config");
const { RendererWindow } = require("./renderer-window");
const pkg = require("../package.json");

// ── Where license.json lives ────────────────────────────────────────────
//
// Tauri put app data in a folder named after the bundle identifier. Electron
// would use the product name; we set it to the identifier the same way, with
// ".electron" on the end. That suffix keeps this app's license.json apart
// from the Tauri app's: they are different builds and may be sold as
// different products (different benefit IDs), and sharing one file would let
// one app overwrite the other's activation.
//
//   macOS:   ~/Library/Application Support/com.schwwaaa.junkpile.wgpu.voxel.feedback.volume.electron/
//   Windows: %APPDATA%\com.schwwaaa.junkpile.wgpu.voxel.feedback.volume.electron\
//   Linux:   ~/.config/com.schwwaaa.junkpile.wgpu.voxel.feedback.volume.electron/
// Must equal "build" → "appId" in package.json (a test checks this). It is
// written out here because electron-builder removes the "build" section
// from the package.json it puts inside the packaged app.
const APP_ID = "com.schwwaaa.junkpile.wgpu.voxel.feedback.volume.electron";
app.setPath("userData", path.join(app.getPath("appData"), APP_ID));

// ── Which Polar world (see license-config.js) ──────────────────────────

const debug = !app.isPackaged;
let buildFlag = "default";
try { buildFlag = JSON.parse(fs.readFileSync(path.join(__dirname, "build-flags.json"), "utf8")).polar; } catch {}
const environment = config.active({ debug, envFlag: process.env.POLAR_ENV, buildFlag });

// What was read, for the Terminal. Never prints the IDs themselves.
function describeId(v) {
  if (typeof v !== "string" || v.trim() === "") return "MISSING";
  if (v.startsWith("PASTE-")) return "still the PASTE- placeholder";
  return `read (${v.length} characters)`;
}
console.error(`[license] settings file: ${require.resolve("./license-config")}`);
console.error(`[license] using the ${environment.name.toUpperCase()} block: organizationId ${describeId(environment.organizationId)}, benefitId ${describeId(environment.benefitId)}, trialBenefitId ${describeId(environment.trialBenefitId)} (optional)`);

// ── Licensing: the package ──────────────────────────────────────────────
// license-config.js picked the block above (same rules as the example). The
// package gets both blocks and is told which one to use. It then does
// everything license.js did in the example: reads license.json, calls
// onLicensed (→ opens the renderer) at launch with no network, runs the
// background check, and handles activate / release / reclaim for the page
// through window.polarLicense (its own preload). Must run before
// app.whenReady(), so its preload is registered before the first window.
// electron-polar-license-package is an npm package (Electron has no plugins; see
// the package README). This one call is the whole integration: it registers
// the license IPC commands and the package's preload (window.polarLicense),
// reads license.json, and calls onLicensed when the app may start.
const license = setupPolarLicense({
  production: config.PRODUCTION,
  sandbox: config.SANDBOX,
  useSandbox: environment.name === "sandbox",
  supportContact: config.SUPPORT_CONTACT,
  onLicensed: () => startRenderer(),
});

// ── Linux: turn WebGPU on ───────────────────────────────────────────────
// Chromium (inside Electron) enables WebGPU by default on macOS and Windows,
// not on Linux. Without these two switches the renderer window gets no GPU
// adapter on Linux. They must be set before the app is ready.
if (process.platform === "linux") {
  app.commandLine.appendSwitch("enable-unsafe-webgpu");
  app.commandLine.appendSwitch("enable-features", "Vulkan");
}

// ── The renderer window ────────────────────────────────────────────────

/** Guards against starting the renderer twice (e.g. a double-clicked
 *  Activate button) — Tauri's RendererStarted. */
let renderer = null;

/** Opens the renderer window and waits until WebGPU is running in it.
 *  Only ever called once the license is good — the gate. */
async function startRenderer() {
  if (renderer && renderer.running) return;
  renderer = new RendererWindow();
  await renderer.ready;
}

function rendererCall(cmd) {
  return (args) => {
    if (!renderer) throw "The renderer isn't running.";
    return renderer.call(cmd, args);
  };
}

// ── Commands (Tauri's generate_handler![...]) ──────────────────────────
//
// Same names and arguments as the Tauri commands, so app.js is unchanged.
// The renderer commands are validated in renderer-window.js, with the same
// rules and error text as the Tauri commands.

const COMMANDS = {
  get_renderer_info: () => { if (!renderer) throw "The renderer isn't running."; return renderer.info(); },
  set_param: rendererCall("set_param"),
  set_volume_size: rendererCall("set_volume_size"),
  set_resolution_preset: rendererCall("set_resolution_preset"),
  set_scene: rendererCall("set_scene"),
  set_view_mode: rendererCall("set_view_mode"),
  set_paused: rendererCall("set_paused"),
  clear_volume: rendererCall("clear_volume"),
  reset_params: rendererCall("reset_params"),
  trigger_burst: rendererCall("trigger_burst"),
  toggle_renderer_fullscreen: rendererCall("toggle_renderer_fullscreen"),

  // license_status / activate_license / release_license / the launch check
  // now come from the package, as window.polarLicense (see src/app.js).
  quit_app: () => { app.quit(); },
  /** Name and version for the About window (from package.json). */
  app_info: () => ({ name: app.getName(), version: app.getVersion() }),
};

// ── About menu ──────────────────────────────────────────────────────────
//
// A top-level "About <app>…" item: in the app menu on macOS (where About
// always lives), in a Help menu on Windows and Linux. Clicking it brings the
// controls window forward and opens its About window (src/app.js →
// window.showAbout), which shows the version and the license: Full license
// or Trial (with days left), key, computer, activation date, last check.
// Same as the Tauri app's build_menu() in src-tauri/src/main.rs.

function showAbout() {
  if (!controls) return;
  if (controls.isMinimized()) controls.restore();
  controls.show();
  controls.focus();
  controls.webContents.executeJavaScript("window.showAbout && window.showAbout()").catch(() => {});
}

function buildMenu() {
  const about = { label: `About ${app.getName()}\u2026`, click: showAbout };
  if (process.platform === "darwin") {
    // Replacing Electron's default macOS menu: keep Edit, so copy/paste keep
    // working in the license key field, and the usual app/Window items.
    return Menu.buildFromTemplate([
      { label: app.getName(), submenu: [about, { type: "separator" }, { role: "services" }, { type: "separator" }, { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" }, { role: "quit" }] },
      { role: "editMenu" },
      { role: "windowMenu" },
    ]);
  }
  return Menu.buildFromTemplate([{ label: "Help", submenu: [about] }]);
}

let controls = null;

ipcMain.handle("invoke", async (event, { command, args }) => {
  // Only the controls page may call these.
  if (!controls || event.sender !== controls.webContents) return { ok: false, error: "not allowed" };
  const fn = Object.prototype.hasOwnProperty.call(COMMANDS, command) ? COMMANDS[command] : null;
  if (!fn) return { ok: false, error: `command ${command} not found` };
  try {
    return { ok: true, value: (await fn(args || {})) ?? null };
  } catch (error) {
    return { ok: false, error: typeof error === "string" ? error : String(error && error.message || error) };
  }
});

// ── The controls window (tauri.conf.json → app.windows["controls"]) ────

function createControlsWindow() {
  controls = new BrowserWindow({
    title: "Junkpile wgpu Voxel Feedback Volume · Controls",
    width: 1000, height: 1080, minWidth: 520, minHeight: 720,
    resizable: true,
    backgroundColor: "#05070b",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  // macOS: one menu bar for the whole app (set in whenReady). Windows/Linux:
  // menus belong to a window, so the controls window gets the Help menu and
  // the renderer window keeps none (its full surface stays the picture).
  if (process.platform === "darwin") controls.removeMenu();
  else controls.setMenu(buildMenu());
  // Keep the title above, like Tauri does; Electron would replace it with
  // the page's <title>.
  controls.on("page-title-updated", (e) => e.preventDefault());
  // The page never navigates and never opens windows.
  controls.webContents.on("will-navigate", (e) => e.preventDefault());
  controls.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  controls.loadFile(path.join(__dirname, "..", "src", "index.html"));
  // Closing the controls window quits the app (same as Tauri's CloseRequested).
  controls.on("closed", () => { controls = null; app.quit(); });
}

app.on("before-quit", () => { if (renderer) renderer.stop(); });
app.on("window-all-closed", () => app.quit());

// ── setup() ─────────────────────────────────────────────────────────────

app.whenReady().then(() => {
  if (process.platform === "darwin") Menu.setApplicationMenu(buildMenu());
  createControlsWindow();
  // "Licensed? Open the renderer, then check in the background" is done by
  // the package (onLicensed above).
});
