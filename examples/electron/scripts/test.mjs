// npm test — the example's own checks (the licensing scenarios are the
// package's tests).
import { spawnSync } from "node:child_process";
const r = spawnSync(process.execPath, ["--test", "--test-reporter=spec", "test/example.test.js"], { stdio: "inherit" });
process.exit(r.status ?? 1);
