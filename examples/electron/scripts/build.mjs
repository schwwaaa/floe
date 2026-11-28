// npm run build            → packaged app talking to PRODUCTION Polar
// npm run build:sandbox    → packaged app talking to the SANDBOX
//
// The Electron version of `tauri build` (and `--features polar-sandbox`):
//   1. writes electron/build-flags.json so the packaged app knows its Polar
//      world (packaged apps ignore POLAR_ENV — see license-config.js)
//   2. electron-builder packages the app for THIS computer's OS into dist/
//   3. puts build-flags.json back to "default"

import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";

const polar = process.argv.includes("--sandbox") ? "sandbox" : "production";
const flags = "electron/build-flags.json";
const reset = () => writeFileSync(flags, '{ "polar": "default" }\n');

console.log(`Packaging for Polar ${polar}.`);
writeFileSync(flags, `{ "polar": "${polar}" }\n`);
const r = spawnSync("npx", ["electron-builder", "--publish", "never"], { stdio: "inherit", shell: process.platform === "win32" });
reset();
if (r.status !== 0) { console.error("electron-builder failed"); process.exit(1); }
console.log(`Done. The app is in dist/ (Polar ${polar}).`);
