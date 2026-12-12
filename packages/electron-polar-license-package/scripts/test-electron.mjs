// npm run test:electron — drives a real Electron window:
//   launch 1: no license → the drop-in gate shows (with its details rows);
//             type a key, submit → gate closes, onLicensed runs
//   launch 2: licensed → no gate, onLicensed runs at launch with no network
//             wait; the launch check reports "confirmed"
//   (seller revokes the key)
//   launch 3: the check finds it; this session keeps running, no gate
//   launch 4: the gate shows "Deactivated"; after the seller re-enables the
//             key, entering it works again; release() frees the computer
//   trial:    a trial key → "Trial started" popup, panel shows Trial + days
//             left and an upgrade field; a paid key there → "Thank you!"
//   trial end: Polar expires a trial → next launch's gate says "Your trial
//             has ended"
// Uses tools/mock-polar.py (repo root) and a throwaway profile folder.

import { spawn } from "node:child_process";
import { mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { setTimeout as sleep } from "node:timers/promises";

const electron = createRequire(import.meta.url)("electron");
const data = mkdtempSync(join(tmpdir(), "pl-electron-"));
const python = process.platform === "win32" ? "python" : "python3";
const mock = spawn(python, ["../../tools/mock-polar.py", "11111111-1111-4111-8111-111111111111", "8787"], { stdio: "ignore" });
await sleep(800);

let failures = 0;
const check = (ok, what) => { console.log(`${ok ? "✔" : "✖"} ${what}`); if (!ok) failures++; };

async function launch(dir = data) {
  const args = ["test/electron-app", "--remote-debugging-port=9333"];
  // Chromium's sandbox can't start as root (containers) or on CI runners that
  // restrict user namespaces (GitHub's Ubuntu images). Test harness only.
  if ((process.getuid && process.getuid() === 0) || process.env.CI) args.push("--no-sandbox");
  const child = spawn(electron, args, { env: { ...process.env, PL_TEST_DATA: dir, POLAR_API_BASE_OVERRIDE: "http://127.0.0.1:8787" } });
  let log = "";
  child.stderr.on("data", (d) => { log += d; });
  let page;
  for (let i = 0; i < 80 && !page; i++) {
    try { page = (await (await fetch("http://127.0.0.1:9333/json")).json()).find((t) => t.type === "page"); } catch {}
    if (!page) await sleep(250);
  }
  if (!page) {
    child.kill();
    mock.kill();
    console.error("✖ The Electron window didn't open within 20 s. Electron's output:\n" + log.slice(-3000));
    process.exit(1);
  }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r));
  let id = 0; const waiting = new Map();
  ws.addEventListener("message", (m) => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d.result); });
  const ev = (expression) => new Promise((r) => { const n = ++id; waiting.set(n, (res) => r(res.result.value)); ws.send(JSON.stringify({ id: n, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } })); });
  await sleep(1500);
  // Don't wait for quit()'s reply: the app is gone before it can answer.
  const quit = async () => {
    const exited = new Promise((r) => child.once("exit", r));
    ev("polarLicense.quit()");
    await Promise.race([exited, sleep(5000).then(() => child.kill())]);
    ws.close();
  };
  return { ev, quit, log: () => log };
}

// ── launch 1 ──
let a = await launch();
check(await a.ev("!!document.querySelector('.pl-gate')"), "fresh computer: the gate is shown");
const details = await a.ev("document.querySelector('.pl-gate .pl-details').innerText");
check(/Status\s+Not activated/.test(details) && /Server\s+Polar sandbox \(test\)/.test(details), "gate shows the details rows (Status, This computer, Key, Activated, Server, Last check)");
await a.ev("const i=document.querySelector('.pl-gate input'); i.value='NOPE'; document.querySelector('.pl-gate form').requestSubmit(); 1");
await sleep(1500);
check((await a.ev("document.querySelector('.pl-gate .pl-message').textContent")).startsWith("That license key wasn't recognized."), "wrong key: customer message shown in the gate");
await a.ev("const j=document.querySelector('.pl-gate input'); j.value='GOOD-KEY'; document.querySelector('.pl-gate form').requestSubmit(); 1");
await sleep(2000);
check(!(await a.ev("!!document.querySelector('.pl-gate')")), "good key: the gate closes");
check(a.log().includes("[test-app] onLicensed"), "good key: onLicensed ran");
check(existsSync(join(data, "license.json")), "license.json saved");
const done = await a.ev("(document.querySelector('.pl-activated')||{}).innerText||''");
check(/Activated/i.test(done) && /Thank you!/.test(done) && /License\s+Full license/.test(done), "paid key: 'Thank you!' popup says Full license");
await a.ev("document.querySelector('.pl-activated button').click(); 1");
check(!(await a.ev("!!document.querySelector('.pl-activated')")), "popup closes with Continue");
await a.quit();

// ── launch 2 ──
let b = await launch();
check(!(await b.ev("!!document.querySelector('.pl-gate')")), "licensed relaunch: no gate");
check(b.log().includes("[test-app] onLicensed"), "licensed relaunch: onLicensed ran at launch");
const c = await b.ev("polarLicense.waitForLaunchCheck(10000, 300)");
check(c.state === "confirmed", `launch check: ${c.state} — "${c.message}"`);
await b.ev("PolarLicenseUI.openPanel(); 1");
await sleep(700);
const panel = await b.ev("document.querySelector('.pl-panel .pl-details').innerText");
check(/Status\s+Activated/.test(panel) && /Last check\s+License confirmed\./.test(panel), "license panel shows Activated + License confirmed.");
check(/License\s+Full license/.test(panel) && !(await b.ev("!!document.querySelector('.pl-panel .pl-upgrade')")), "panel: Full license, no upgrade field");
await b.quit();

// ── seller revokes the key ──
const seller = (action) => fetch(`http://127.0.0.1:8787/mock/${action}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: "GOOD-KEY" }) });
await seller("revoke");

// ── launch 3: the check finds the revocation; this session keeps running ──
let c3 = await launch();
const r3 = await c3.ev("polarLicense.waitForLaunchCheck(10000, 300)");
check(r3.state === "deactivated", `launch after revoke: check says ${r3.state}`);
check(c3.log().includes("[test-app] onLicensed"), "launch after revoke: app started (onLicensed)");
check(!(await c3.ev("!!document.querySelector('.pl-gate')")), "launch after revoke: no gate over the running session");
check((await c3.ev("polarLicense.getStatus()")).licensed, "launch after revoke: status stays licensed for this session");
await c3.quit();

// ── launch 4: now the gate shows, marked Deactivated ──
let d = await launch();
check(await d.ev("!!document.querySelector('.pl-gate')"), "next launch: the gate is shown");
check(/Status\s+Deactivated/.test(await d.ev("document.querySelector('.pl-gate .pl-details').innerText")), "next launch: gate says Deactivated");
check(!d.log().includes("[test-app] onLicensed"), "next launch: app not started");
// seller re-enables; the same computer enters the key again
await seller("reinstate");
await d.ev("const k=document.querySelector('.pl-gate input'); k.value='GOOD-KEY'; document.querySelector('.pl-gate form').requestSubmit(); 1");
await sleep(2500);
check(!(await d.ev("!!document.querySelector('.pl-gate')")) && d.log().includes("[test-app] onLicensed"), "re-enabled key: activates again on this computer");
await d.ev("polarLicense.release()");
check(!existsSync(join(data, "license.json")), "release(): license.json deleted after Polar confirmed");
await d.quit();

// ── trial: activate, popup, panel, upgrade ──
const post = (action, body) => fetch(`http://127.0.0.1:8787/mock/${action}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const trialData = mkdtempSync(join(tmpdir(), "pl-electron-trial-"));
let t1 = await launch(trialData);
await t1.ev("const ti=document.querySelector('.pl-gate input'); ti.value='TRIAL-KEY'; document.querySelector('.pl-gate form').requestSubmit(); 1");
await sleep(2000);
const tp = await t1.ev("(document.querySelector('.pl-activated')||{}).innerText||''");
check(/Trial started/i.test(tp) && /Your 14-day trial has started/.test(tp), "trial key: 'Your 14-day trial has started' popup");
check(/License\s+Trial — 14 days left/.test(tp) && /Trial ends\s+\S/.test(tp), "trial popup: License Trial — 14 days left, Trial ends date");
await t1.ev("document.querySelector('.pl-activated button').click(); PolarLicenseUI.openPanel(); 1");
await sleep(700);
const tpanel = await t1.ev("document.querySelector('.pl-panel .pl-details').innerText");
check(/License\s+Trial — 14 days left/.test(tpanel) && /Trial ends/.test(tpanel), "panel (About): Trial — 14 days left + Trial ends");
check(await t1.ev("!!document.querySelector('.pl-panel .pl-upgrade input')"), "panel on a trial: field to enter the full license key");
await t1.ev("const u=document.querySelector('.pl-panel .pl-upgrade input'); u.value='NOPE'; document.querySelector('.pl-panel .pl-upgrade').requestSubmit(); 1");
await sleep(1200);
check((await t1.ev("document.querySelector('.pl-panel .pl-upgrade .pl-message').textContent")).startsWith("That license key wasn't recognized."), "upgrade typo: message shown, trial kept");
await t1.ev("const u2=document.querySelector('.pl-panel .pl-upgrade input'); u2.value='GOOD-KEY-3'; document.querySelector('.pl-panel .pl-upgrade').requestSubmit(); 1");
await sleep(2000);
const up = await t1.ev("(document.querySelector('.pl-activated')||{}).innerText||''");
check(/Thank you!/.test(up) && /License\s+Full license/.test(up), "upgrade: 'Thank you!' popup, Full license");
const after = await t1.ev("polarLicense.getStatus()");
check(after.kind === "paid" && after.trialDaysLeft === null, "upgrade: status is paid");
await t1.quit();

// ── trial end: next launch's gate says so ──
const endData = mkdtempSync(join(tmpdir(), "pl-electron-trial-end-"));
let e1 = await launch(endData);
await e1.ev("const ei=document.querySelector('.pl-gate input'); ei.value='TRIAL-KEY-2'; document.querySelector('.pl-gate form').requestSubmit(); 1");
await sleep(2000);
check((await e1.ev("polarLicense.getStatus()")).kind === "trial", "second trial key activated");
await e1.quit();
await post("expire", { key: "TRIAL-KEY-2" });
let e2 = await launch(endData);
const ec = await e2.ev("polarLicense.waitForLaunchCheck(10000, 300)");
check(ec.state === "deactivated" && ec.message.startsWith("Your trial has ended."), `launch after expiry: "${ec.message}"`);
check(!(await e2.ev("!!document.querySelector('.pl-gate')")), "launch after expiry: this session keeps running");
await e2.quit();
let e3 = await launch(endData);
const eg = await e3.ev("(document.querySelector('.pl-gate')||{}).innerText||''");
check(/Trial ended/i.test(eg) && /Your trial has ended/.test(eg) && /Status\s+Trial ended/.test(eg), "next launch: gate says 'Your trial has ended', Status Trial ended");
check(!e3.log().includes("[test-app] onLicensed"), "next launch: app not started");
await e3.quit();

mock.kill();
console.log(failures ? `\n${failures} check(s) failed` : "\nAll Electron checks passed.");
process.exit(failures ? 1 : 0);
