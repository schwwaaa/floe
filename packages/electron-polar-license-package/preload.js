// Registered automatically by setupPolarLicense() with
// session.registerPreloadScript, so it runs in every page next to your own
// preload. It works in sandboxed pages (it only needs `electron`).
//
// It gives the page `window.polarLicense` — the same calls as
// tauri-plugin-polar-license-api:
//
//   await polarLicense.getStatus()          → LicenseStatus (local, instant)
//   await polarLicense.activate(key)        → LicenseStatus, or throws { kind, message }
//   await polarLicense.release()            → frees this computer, or throws { kind, message }
//   await polarLicense.getLaunchCheck()     → { state, message }
//   await polarLicense.waitForLaunchCheck() → polls until state isn't "pending"
//   polarLicense.quit()                     → quits the app (for a gate's Quit button)

"use strict";

const { contextBridge, ipcRenderer } = require("electron");

async function call(command, args) {
  const r = await ipcRenderer.invoke("polar-license", { command, args });
  if (!r.ok) throw r.error; // { kind, message }
  return r.value;
}

const api = {
  getStatus: () => call("status"),
  activate: (key) => call("activate", { key }),
  release: () => call("release"),
  getLaunchCheck: () => call("launchCheck"),
  waitForLaunchCheck: async (timeoutMs = 30000, intervalMs = 1000) => {
    const started = Date.now();
    for (;;) {
      const check = await call("launchCheck");
      if (check.state !== "pending" || Date.now() - started > timeoutMs) return check;
      await new Promise((r) => setTimeout(r, intervalMs));
    }
  },
  quit: () => call("quit"),
};

if (process.contextIsolated) {
  contextBridge.exposeInMainWorld("polarLicense", api);
} else {
  window.polarLicense = api;
}
