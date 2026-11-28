// npm run dev              → Electron, Polar sandbox
// npm run dev:production   → Electron, Polar production (POLAR_ENV, dev runs only;
//                            see electron/license-config.js)
//
// (dev:metal / dev:metal:production are the same commands under the Tauri
//  app's names. Electron picks the GPU API itself: Metal on macOS,
//  Direct3D on Windows, Vulkan on Linux.)

import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const production = process.argv.includes("--production");
const electron = createRequire(import.meta.url)("electron"); // the path to the Electron binary
const env = { ...process.env };
if (production) env.POLAR_ENV = "production";
const child = spawn(electron, ["."], { stdio: "inherit", env });
child.on("error", (error) => { console.error(`Could not start Electron: ${error.message}`); process.exit(1); });
child.on("exit", (code, signal) => { if (signal) { console.error(`Electron exited from signal ${signal}`); process.exit(1); } process.exit(code ?? 1); });
