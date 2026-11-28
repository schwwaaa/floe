// Customer scenarios against a fake Polar (tools/mock-polar.py at the repo root, port 8787).
// The same scenarios as the voxel app's license.rs / license.js tests, run
// through this package's createLicensing(). Errors here are LicenseError
// objects, so each check also asserts the machine-readable `kind`.
//
// Run with `npm test`.

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { createLicensing, ErrorKind, LaunchState, production, sandbox } = require("../lib/core");
const index = require("../index.js");

const TRIAL_BENEFIT = "22222222-2222-4222-8222-222222222222";
const ENV = { name: "sandbox", apiBase: "http://127.0.0.1:8787", organizationId: "00000000-0000-4000-8000-000000000000", benefitId: "11111111-1111-4111-8111-111111111111", trialBenefitId: TRIAL_BENEFIT };
const make = (dir, extra = {}) => createLicensing({ environment: ENV, dir, debug: true, supportContact: "you@example.com", reclaimUrl: "http://127.0.0.1:8787", log: () => {}, ...extra });
const DAY = 86_400_000;
const SUPPORT = "Need help? Contact";

test("environment choice: dev → sandbox, POLAR_ENV only in dev, packaged → production, useSandbox wins", () => {
  const p = production("o", "b"), s = sandbox("o", "b");
  const c = (x) => index.chooseEnvironment({ production: p, sandbox: s, ...x }).name;
  assert.equal(c({ isPackaged: false }), "sandbox");
  assert.equal(c({ isPackaged: false, envFlag: "production" }), "production");
  assert.equal(c({ isPackaged: true }), "production");
  assert.equal(c({ isPackaged: true, envFlag: "sandbox" }), "production", "packaged apps ignore POLAR_ENV");
  assert.equal(c({ isPackaged: true, useSandbox: true }), "sandbox");
  assert.equal(c({ isPackaged: false, useSandbox: false }), "production");
});

test("not configured and empty key", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pl-"));
  const l = createLicensing({ environment: { ...ENV, organizationId: "PASTE-X" }, dir, debug: true, log: () => {} });
  assert.equal(l.status().configured, false);
  await assert.rejects(l.activate("K"), (e) => e.kind === ErrorKind.notConfigured);
  await assert.rejects(make(dir).activate("   "), (e) => e.kind === ErrorKind.emptyKey);
  await assert.rejects(make(dir).release(), (e) => e.kind === ErrorKind.nothingToRelease);
});

test("fingerprint is stable, hashed, and matches the Rust formula", () => {
  const { machineFingerprint, rawMachineId } = require("../lib/fingerprint");
  const crypto = require("node:crypto");
  const a = machineFingerprint();
  assert.equal(a, machineFingerprint());
  assert.equal(a.length, 64);
  assert.equal(a, crypto.createHash("sha256").update(`polar-license-v1:${rawMachineId()}`).digest("hex"));
});

async function polarActivationCount(key) {
  const r = await fetch(`http://127.0.0.1:8787/mock/count?key=${key}`);
  return (await r.json()).activations;
}

async function seller(action, key) {
  await fetch(`http://127.0.0.1:8787/mock/${action}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key }),
  });
}

const mockRunning = () => new Promise((resolve) => {
  const s = net.connect(8787, "127.0.0.1");
  s.on("connect", () => { s.destroy(); resolve(true); });
  s.on("error", () => resolve(false));
});

const fails = async (p) => { try { await p; } catch (e) { return e; } assert.fail("expected an error"); };

/** Full scenarios against tools/mock-polar.py on port 8787 (skipped when
 *  it isn't running). Each step prints what a customer would see. */
test("customer_scenarios_against_mock_polar", async (t) => {
  if (!(await mockRunning())) return t.skip("mock-polar not running");
  const dir = path.join(os.tmpdir(), `polar-license-test-${process.pid}`);
  const L = make(dir);
  fs.rmSync(dir, { recursive: true, force: true });
  const show = (step, text) => console.log(`\n[${step}]\n  ${text}`);

  // ── Basics ──
  let e = await fails(L.activate("NOPE"));
  show("typo'd key", e.message);
  assert.equal(e.kind, ErrorKind.notRecognized);
  assert.ok(e.message.startsWith("That license key wasn't recognized."));

  e = await fails(L.activate("OTHER-PRODUCT-KEY"));
  show("key for another product", e.message);
  assert.equal(e.kind, ErrorKind.wrongProduct);
  assert.ok(e.message.startsWith("This license key is for a different product."));

  let s = await L.activate("  GOOD-KEY \n");
  assert.ok(s.licensed);
  show("good key", "activated");

  assert.equal((await L.launchCheck()).state, LaunchState.confirmed);
  show("launch check while valid", L.describe(LaunchState.confirmed));

  process.env.POLAR_API_BASE_OVERRIDE = "http://127.0.0.1:9";
  let r = await L.launchCheck();
  delete process.env.POLAR_API_BASE_OVERRIDE;
  assert.ok(r.state === LaunchState.offline && L.status().licensed);
  show("launch check offline", r.message);

  // ── YOUR SEQUENCE: activate → seller revokes → relaunch → relaunch → enter key ──
  await seller("revoke", "GOOD-KEY");
  r = await L.launchCheck();
  assert.equal(r.state, LaunchState.deactivated);
  show("launch after seller revokes (License card)", r.message);
  assert.ok(!L.status().licensed, "next launch asks for a key");
  assert.ok(L.status().deactivated, "License required window shows Deactivated");

  e = await fails(L.activate("GOOD-KEY"));
  show("re-entering the REVOKED key on the same computer", e.message);
  assert.equal(e.kind, ErrorKind.deactivated);
  assert.ok(e.message.startsWith("This license key has been deactivated."), `must not say 'another computer': ${e.message}`);

  // ── YOUR SUNDAY TEST: seller re-enables the key → same computer enters
  //    it again. Real Polar no longer accepts the OLD activation but still
  //    counts it, so the Worker must release it.
  await seller("reinstate", "GOOD-KEY");
  s = await L.activate("GOOD-KEY");
  assert.ok(s.licensed, "re-enabled key activates again on the same computer");
  assert.equal(await polarActivationCount("GOOD-KEY"), 1, "old activation released, new one made");
  show("re-entering the key after the seller re-enables it", "activated (Worker released the old activation)");
  assert.equal((await L.launchCheck()).state, LaunchState.confirmed);

  // ── A second computer with the same key ──
  const other = make(path.join(dir, "other-computer"));
  process.env.LICENSE_TEST_MACHINE = "a-different-computer";
  e = await fails(other.activate("GOOD-KEY"));
  delete process.env.LICENSE_TEST_MACHINE;
  show("same key on a second computer", e.message);
  assert.equal(e.kind, ErrorKind.inUseElsewhere);
  assert.ok(e.message.startsWith("This license key is already activated on another computer."), `reclaim must not release another computer's activation: ${e.message}`);
  assert.ok(L.status().licensed);

  // ── Copied license file must not unlock another machine ──
  const v = JSON.parse(fs.readFileSync(L.filePath, "utf8"));
  const real = v.machine;
  v.machine = "0".repeat(64);
  fs.writeFileSync(L.filePath, JSON.stringify(v));
  assert.ok(!L.status().licensed);
  v.machine = real;
  fs.writeFileSync(L.filePath, JSON.stringify(v));

  // ── Release → key moves to the second computer ──
  await L.release();
  assert.ok(!L.status().licensed);
  process.env.LICENSE_TEST_MACHINE = "a-different-computer";
  assert.ok((await other.activate("GOOD-KEY")).licensed, "moves to second computer");
  delete process.env.LICENSE_TEST_MACHINE;
  show("release here, activate on the second computer", "activated");

  // ── RECLAIM: same computer, license file lost (app data deleted, app
  //    reinstalled, macOS reinstalled) ──
  const wiped = make(path.join(dir, "wiped-computer"));
  await wiped.activate("GOOD-KEY-2");
  assert.equal(await polarActivationCount("GOOD-KEY-2"), 1);
  fs.unlinkSync(wiped.filePath); // the wipe
  assert.ok(!wiped.status().licensed, "after the wipe the popup appears");
  s = await wiped.activate("GOOD-KEY-2");
  assert.ok(s.licensed, "same computer reclaims its own activation");
  assert.equal(await polarActivationCount("GOOD-KEY-2"), 1, "old activation released, new one made: still 1");
  show("license file lost, same computer enters key again", "activated (Worker released this computer's old activation)");

  // ── Wipe + Worker unreachable → falls back to the plain message ──
  fs.unlinkSync(wiped.filePath);
  process.env.LICENSE_TEST_RECLAIM_URL = "http://127.0.0.1:9";
  e = await fails(wiped.activate("GOOD-KEY-2"));
  delete process.env.LICENSE_TEST_RECLAIM_URL;
  show("license file lost + Worker unreachable", e.message);
  assert.ok(e.message.startsWith("This license key is already activated on another computer."));

  // ── Wipe + key revoked → can't be reclaimed, says deactivated ──
  await seller("revoke", "GOOD-KEY-2");
  e = await fails(wiped.activate("GOOD-KEY-2"));
  show("license file lost + key revoked", e.message);
  assert.ok(e.message.startsWith("This license key has been deactivated."), e.message);
  assert.equal(await polarActivationCount("GOOD-KEY-2"), 1, "revoked key's activation not released");

  fs.rmSync(dir, { recursive: true, force: true });
});

test("trial benefit placeholders turn trials off", () => {
  const { trialBenefitOf } = require("../lib/core");
  assert.equal(trialBenefitOf({}), null);
  assert.equal(trialBenefitOf({ trialBenefitId: "PASTE-TRIAL-BENEFIT-ID" }), null);
  assert.equal(trialBenefitOf({ trialBenefitId: " abc " }), "abc");
  const p = production("o", "b", { trialBenefitId: "t" });
  assert.equal(p.trialBenefitId, "t");
});

test("old license files (no expires_at) still load as paid", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pl-old-"));
  const L = make(dir);
  fs.writeFileSync(L.filePath, JSON.stringify({
    version: 1, environment: "sandbox", organization_id: ENV.organizationId, benefit_id: ENV.benefitId,
    key: "OLD", display_key: "****-OLDKEY", activation_id: "a", label: "Mac", machine: L.machineFingerprint(),
    activated_at: "2026-11-01T00:00:00Z", revoked: false,
  }));
  const s = L.status();
  assert.ok(s.licensed);
  assert.equal(s.kind, "paid");
  assert.equal(s.expiresAt, null);
  assert.equal(s.trialDaysLeft, null);
  assert.equal(s.trialEnded, false);
});

/** Paid and trial keys against the mock (skipped when it isn't running). */
test("trial_scenarios_against_mock_polar", async (t) => {
  if (!(await mockRunning())) return t.skip("mock-polar not running");
  const dir = path.join(os.tmpdir(), `polar-license-trial-${process.pid}`);
  fs.rmSync(dir, { recursive: true, force: true });
  const show = (step, text) => console.log(`\n[${step}]\n  ${text}`);

  // ── Trial activates, shows 14 days ──
  const L = make(dir);
  let s = await L.activate("TRIAL-KEY");
  assert.ok(s.licensed);
  assert.equal(s.kind, "trial");
  assert.equal(s.trialDaysLeft, 14);
  assert.ok(typeof s.expiresAt === "string");
  const end = Date.parse(s.expiresAt);
  show("trial key", `activated: ${s.kind}, ${s.trialDaysLeft} days left, ends ${s.expiresAt}`);
  let c = await L.launchCheck();
  assert.equal(c.state, LaunchState.confirmed);
  assert.equal(c.message, "Trial confirmed: 14 days left.");

  // ── Launch on day 10 → 4 days left ──
  const day10 = make(dir, { clock: () => end - 4 * DAY + 60_000 });
  assert.equal(day10.status().trialDaysLeft, 4);

  // ── Launch after the end date, offline → gate says the trial ended ──
  const offlineEnv = { ...ENV, apiBase: "http://127.0.0.1:9" };
  const after = createLicensing({ environment: offlineEnv, dir, debug: true, log: () => {}, clock: () => end + DAY });
  s = after.status();
  assert.ok(!s.licensed, "next launch after the end: gate, even offline");
  assert.ok(s.trialEnded);
  assert.equal(s.deactivated, false, "says 'trial ended', not 'deactivated'");
  assert.equal(s.previousKey, "****-AL-KEY");
  show("launch after the trial ended (offline)", "gate: Your trial has ended");

  // ── Never mid-session: this session started before the end ──
  assert.ok(L.status().licensed, "the running session isn't touched");

  // ── Polar expires it; the launch check of a session that started before ──
  await fetch("http://127.0.0.1:8787/mock/expire", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: "TRIAL-KEY" }) });
  c = await L.launchCheck();
  assert.equal(c.state, LaunchState.deactivated);
  assert.ok(c.message.startsWith("Your trial has ended."), c.message);
  show("launch check after Polar expired the trial", c.message);

  // ── Re-entering the ended trial key → expired ──
  const next = make(dir);
  assert.ok(next.status().trialEnded);
  let e = await fails(next.activate("TRIAL-KEY"));
  assert.equal(e.kind, ErrorKind.expired);
  assert.ok(e.message.startsWith("This license key has expired."), e.message);
  show("re-entering the ended trial key", e.message);

  // ── Seller extends the trial → same key works again, same slot ──
  const later = new Date(Date.now() + 5 * DAY).toISOString();
  await fetch("http://127.0.0.1:8787/mock/set-expiry", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: "TRIAL-KEY", expires_at: later }) });
  s = await next.activate("TRIAL-KEY");
  assert.ok(s.licensed && s.kind === "trial" && s.trialDaysLeft === 5, JSON.stringify(s));
  assert.equal(await polarActivationCount("TRIAL-KEY"), 1, "same slot reused");
  show("seller extended the trial; key entered again", `${s.trialDaysLeft} days left`);

  // ── Upgrade: a typo leaves the trial; the paid key replaces it ──
  e = await fails(next.activate("NOPE"));
  assert.equal(e.kind, ErrorKind.notRecognized);
  assert.equal(next.status().kind, "trial");
  s = await next.activate("GOOD-KEY-3");
  assert.equal(s.kind, "paid");
  assert.equal(s.trialDaysLeft, null);
  assert.equal(s.expiresAt, null);
  assert.equal(await polarActivationCount("TRIAL-KEY"), 0, "trial slot released");
  assert.equal(await polarActivationCount("GOOD-KEY-3"), 1);
  show("upgrade from trial to paid", "activated (paid); the trial's activation was released");
  assert.equal((await next.activate("TRIAL-KEY-2")).kind, "paid", "paid: a trial key changes nothing");
  assert.equal(await polarActivationCount("TRIAL-KEY-2"), 0);
  assert.equal((await next.launchCheck()).message, "License confirmed.");

  // ── Paid works offline long after any trial date ──
  const yearLater = createLicensing({ environment: offlineEnv, dir, debug: true, log: () => {}, clock: () => Date.now() + 400 * DAY });
  assert.ok(yearLater.status().licensed);
  assert.equal((await yearLater.launchCheck()).state, LaunchState.offline);

  // ── No trial benefit configured → trial keys are another product ──
  const noTrial = createLicensing({ environment: { ...ENV, trialBenefitId: "" }, dir: path.join(dir, "no-trial"), debug: true, log: () => {} });
  e = await fails(noTrial.activate("TRIAL-KEY-2"));
  assert.equal(e.kind, ErrorKind.wrongProduct);
  assert.equal(await polarActivationCount("TRIAL-KEY-2"), 0, "slot returned");

  fs.rmSync(dir, { recursive: true, force: true });
});
