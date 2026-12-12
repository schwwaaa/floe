# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- Drop-in UI: optional `onBuy` shows a "Get a key" button on the gate (wording key `buy`). Contributed from FRED.
- `Builder::check_every_days(n)` (`Config::check_interval`) and `Licensing::check_due()`: the background launch check runs only when Polar hasn't confirmed the license for `n` days. Default `0` keeps checking at every launch. The license file gains an optional `checked_at` field; existing files load unchanged. Contributed from FRED's copy of the plugin.
- `tests/sparing_check.rs`.
- `examples/minimal`: the Quick start as a runnable app (one window, the drop-in UI). `cargo run --features polar-mock` runs it against `tools/mock-polar.py`. Not part of the published crate (`exclude`).

## [0.1.0] - 2026-12-12

First release published on [crates.io](https://crates.io/crates/tauri-plugin-polar-license).
It includes everything below: the original plugin (developed by 2026-11-15)
and the paid/trial key support added after it.

### Added
- Tauri v2 plugin `polar-license`: activate, release, status and launch-check commands, with permissions (`polar-license:default`).
- `Builder` with production and sandbox environments, `on_licensed` startup gating (main thread, once per process), reclaim URL, support contact, stderr logging and license file name.
- `PolarLicenseExt` for `app.polar_license()`.
- Standalone `Licensing` core usable without Tauri.
- License file bound to a SHA-256 machine fingerprint; atomic writes; environment and benefit checks.
- Non-blocking launch check: only genuine Polar `ResourceNotFound` replies mark a license deactivated, effective at the next launch.
- Reclaim: automatic recovery of a computer's own activation via an optional Cloudflare Worker (`worker/`), with a curl-only `deploy.sh`.
- Typed errors (`ErrorKind`) with customer-ready messages and an optional support line.
- TypeScript bindings (`tauri-plugin-polar-license-api`).
- Drop-in UI: activation gate and license panel, themeable via CSS variables, CSP-safe.
- Fake-Polar test suite reproducing production behavior (revoke permanent, disable reversible, rotation keeps activations).
- Documentation: Polar setup, how it works, caveats, Rust API, front end, Worker, tracking activations, support playbook, testing, terminology.

### Added: paid and trial keys

- **Paid and trial keys.** Optional trial benefit (`Builder::production_trial` / `sandbox_trial`, `Environment::with_trial`). Keys are classified by the benefit Polar reports (`LicenseKind::Paid` / `Trial`), never by their text.
- `LicenseStatus` fields `kind`, `expires_at`, `trial_days_left`, `trial_ended` (TypeScript: `kind`, `expiresAt`, `trialDaysLeft`, `trialEnded`).
- A trial ends at the first launch on or after Polar's `expires_at` (saved in `license.json`), even offline; never mid-session.
- Entering a paid key while on a trial upgrades in place and releases the trial's activation.
- The launch check saves a changed expiry date (an extended trial), and reports "Trial confirmed: N days left." / "Your trial has ended…".
- `ErrorKind::Expired` ("This license key has expired…") for keys Polar refuses as past their date.
- Drop-in UI: "Activated" popup (full license or trial, with end date) via `showActivated`; trial-ended gate wording; panel rows *License*, *Trial ends*, optional *Version* (`appVersion`); on a trial, a field to enter the full license key (`onUpgraded`). Options `confirmActivation`, `appVersion`, `onUpgraded`; new `text` keys.
- `docs/trials.md`; caveat C20; Polar setup §12; walkthrough 5.6.
- Tests: 10 trial scenarios; the fake Polar issues expiring keys and answers expired keys like Polar's server code.

**Changed:**
- `license.json` may contain `expires_at`. Files written before this version load unchanged (as paid keys).
