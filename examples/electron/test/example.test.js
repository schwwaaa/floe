// The example's own checks. The licensing scenarios are the package's tests
// (electron-polar-license-package: npm test and npm run test:electron).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("the electron-polar-license-package package is installed and loads", () => {
  const pkg = require("electron-polar-license-package");
  assert.equal(typeof pkg.setupPolarLicense, "function");
  assert.equal(pkg.machineFingerprint().length, 64);
});

test("the installed package is the one in this repo, with paid/trial support", () => {
  const app = require("../package.json");
  assert.equal(app.dependencies["electron-polar-license-package"], "file:../../packages/electron-polar-license-package");
  const pkg = require("electron-polar-license-package");
  assert.equal(typeof pkg.trialBenefitOf, "function", "an older package without trials is installed: run npm install");
  assert.equal(pkg.trialBenefitOf({ trialBenefitId: "t" }), "t");
});

test("license-config.js blocks are in the shape the package expects", () => {
  const c = require("../electron/license-config");
  for (const e of [c.PRODUCTION, c.SANDBOX]) {
    for (const k of ["name", "apiBase", "organizationId", "benefitId", "trialBenefitId"]) assert.equal(typeof e[k], "string", k);
  }
});

test("renderer commands validate like the Tauri commands", () => {
  const { toRenderCommand } = require("../electron/render-commands");
  const err = (fn) => { try { fn(); } catch (e) { return e; } assert.fail("expected an error"); };
  assert.equal(err(() => toRenderCommand("set_param", { name: "nope", value: 1 })), "unknown parameter: nope");
  assert.equal(err(() => toRenderCommand("set_scene", { scene: 4 })), "scene must be between 0 and 3");
});

test("app_id_in_main_js_matches_package_json", () => {
  const pkg = require("../package.json");
  const main = fs.readFileSync(path.join(__dirname, "..", "electron", "main.js"), "utf8");
  assert.ok(main.includes(`const APP_ID = "${pkg.build.appId}";`));
});

test("the About menu and app_info command are wired", () => {
  const main = fs.readFileSync(path.join(__dirname, "..", "electron", "main.js"), "utf8");
  assert.ok(main.includes("window.showAbout && window.showAbout()"), "menu click opens the About window");
  assert.ok(/app_info: \(\) =>/.test(main), "app_info command");
  const page = fs.readFileSync(path.join(__dirname, "..", "src", "app.js"), "utf8");
  assert.ok(page.includes("window.showAbout = showAbout;"));
  const html = fs.readFileSync(path.join(__dirname, "..", "src", "index.html"), "utf8");
  for (const id of ["aboutDialog", "activatedPopup", "licenseKind", "licenseExpires", "aboutUpgrade"]) assert.ok(html.includes(`id="${id}"`), id);
});
