# Changelog

## Unreleased

### Added
- `examples/minimal`: the Quick start as a runnable app (one window, the drop-in UI), with a README for running it against `tools/mock-polar.py`. It is the app formerly at `test/electron-app` (code unchanged); `npm run test:electron` now drives it from there. Not part of the npm package.
- Drop-in UI: optional `onBuy` shows a "Get a key" button on the gate (wording key `buy`). Contributed from FRED.
- **Paid and trial keys.** Optional trial benefit: `production(org, benefit, { trialBenefitId })` / `sandbox(…)`. Keys are classified by the benefit Polar reports (`kind: "paid"` / `"trial"`), never by their text. `trialBenefitOf()` export.
- `LicenseStatus` fields `kind`, `expiresAt`, `trialDaysLeft`, `trialEnded`. An ended trial sets `trialEnded` (not `deactivated`); `previousKey` shows its key.
- A trial ends at the first launch on or after Polar's `expires_at` (saved in `license.json`), even offline; never mid-session.
- Entering a paid key while on a trial upgrades in place and releases the trial's activation.
- The launch check saves a changed expiry date (an extended trial), and reports "Trial confirmed: N days left." / "Your trial has ended…".
- Error kind `expired` ("This license key has expired…") for keys Polar refuses as past their date.
- Drop-in UI: "Activated" popup (full license or trial, with end date) via `showActivated`; trial-ended gate wording and *Status: Trial ended*; panel rows *License*, *Trial ends*, optional *Version* (`appVersion`); on a trial, a field to enter the full license key (`onUpgraded`). Options `confirmActivation`, `appVersion`, `onUpgraded`; new `text` keys.
- `createLicensing({ clock })` for tests.
- `docs/trials.md`; caveat C20; Polar setup §12.
- Tests: trial scenarios in Node (`npm test`: 7 tests) and in a real Electron window (`npm run test:electron`: 34 checks). The fake Polar has trial keys and answers expired keys like Polar's server code.

### Changed
- After `activate()`, the launch check reads "Activated with Polar." (was left at "Not activated."), and after `release()` "Not activated.", matching tauri-plugin-polar-license.
- `license.json` may contain `expires_at`. Files written before this version load unchanged (as paid keys).

## 0.1.0 — 2026-11-19

First release. The Electron counterpart of tauri-plugin-polar-license, with
the behavior of the voxel app's `license.rs`:

- `setupPolarLicense()` for the main process: environment choice, IPC
  handler, auto-registered preload, `onLicensed`, background launch check.
- `window.polarLicense` in every page: `getStatus`, `activate`, `release`,
  `getLaunchCheck`, `waitForLaunchCheck`, `quit`.
- Session status frozen once licensed, so a revocation found by the launch
  check never shows the gate over a running session.
- Drop-in gate and panel (`ui/`), with the gate's details rows.
- `createLicensing()` (`electron-polar-license-package/core`) with no Electron
  dependency.
- Fingerprint identical to the Rust `machine-uid` + SHA-256 version.
- Optional reclaim Worker (`worker/`).
- Tests: Node scenarios against a fake Polar; a real-window Electron test.
