import { spawn } from "node:child_process";

const backend = process.argv[2];
const supported = new Set(["metal", "vulkan", "dx12", "gl"]);
if (!supported.has(backend)) { console.error(`Unknown backend: ${backend ?? "(missing)"}`); process.exit(2); }
const executable = process.platform === "win32" ? "npx.cmd" : "npx";
// Anything after the backend name is passed on to `tauri dev`
// (e.g. --features polar-production).
const child = spawn(executable, ["tauri", "dev", ...process.argv.slice(3)], { stdio: "inherit", env: { ...process.env, WGPU_BACKEND: backend } });
child.on("error", (error) => { console.error(`Could not start Tauri: ${error.message}`); process.exit(1); });
child.on("exit", (code, signal) => { if (signal) { console.error(`Tauri exited from signal ${signal}`); process.exit(1); } process.exit(code ?? 1); });
