// npm test — the Electron version of `cargo test` with mock-polar running.
//   1. starts tools/mock-polar.py (repo root) on port 8787 (needs python3)
//   2. runs test/*.test.js with Node's built-in test runner
//   3. stops the mock

import { spawn, spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const python = process.platform === "win32" ? "python" : "python3";
const mock = spawn(python, ["../../tools/mock-polar.py", "11111111-1111-4111-8111-111111111111", "8787"], { stdio: "ignore" });
mock.on("error", () => console.error("Couldn't start python3: the customer scenarios will be skipped."));
await sleep(800);
const r = spawnSync(process.execPath, ["--test", "--test-reporter=spec", "test/core.test.js"], { stdio: "inherit" });
mock.kill();
process.exit(r.status ?? 1);
