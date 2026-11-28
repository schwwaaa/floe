// node tools/with-mock.mjs "<shell command>"
// Starts tools/mock-polar.py on port 8787, runs the command, stops the mock.
// Used by `npm run test:examples:tauri` (its cargo test needs the mock).
import { spawn, spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const python = process.platform === "win32" ? "python" : "python3";
const mock = spawn(python, [join(root, "tools", "mock-polar.py")], { stdio: "ignore" });
mock.on("error", () => console.error("Couldn't start python3: the mock-based scenarios will be skipped."));
await sleep(800);
const r = spawnSync(process.argv[2], { stdio: "inherit", shell: true, cwd: root });
mock.kill();
process.exit(r.status ?? 1);
