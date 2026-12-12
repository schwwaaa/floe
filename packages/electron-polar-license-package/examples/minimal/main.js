// The smallest Electron app that uses electron-polar-license-package: the
// README's Quick start, runnable (see README.md next to this file). Its IDs
// are the ones tools/mock-polar.py expects. scripts/test-electron.mjs also
// drives this app for the automated window test.

"use strict";

const { app, BrowserWindow } = require("electron");
const path = require("node:path");
const { setupPolarLicense, sandbox, production } = require("../..");

// Used by the automated test only: keep its data out of the real profile.
if (process.env.PL_TEST_DATA) app.setPath("userData", process.env.PL_TEST_DATA);

const license = setupPolarLicense({
  sandbox: sandbox("00000000-0000-4000-8000-000000000000", "11111111-1111-4111-8111-111111111111", {
    reclaimUrl: "http://127.0.0.1:8787",
    trialBenefitId: "22222222-2222-4222-8222-222222222222",
  }),
  production: production("PASTE-ORG", "PASTE-BENEFIT"),
  supportContact: "you@example.com",
  // "Start the engine": here, just a log line the test looks for. Runs once,
  // at launch when already licensed or right after a successful activation.
  onLicensed: (status) => console.error(`[test-app] onLicensed ${status.displayKey}`),
});

app.whenReady().then(() => {
  const win = new BrowserWindow({ width: 900, height: 760, webPreferences: { sandbox: true, contextIsolation: true } });
  win.loadFile(path.join(__dirname, "index.html"));
});
app.on("window-all-closed", () => app.quit());
license.ready.then((s) => console.error(`[test-app] launch status: licensed=${s.licensed}`));
