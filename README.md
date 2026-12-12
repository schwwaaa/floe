<div align="center">

<img src="assets/logo.svg" alt="floe logo" width="128" height="128">

# floe

**Licensing for Tauri and Electron desktop apps sold with
[Polar.sh](https://polar.sh) license keys. Once a computer is activated,
the app always starts, online or offline.**

![Tauri v2](https://img.shields.io/badge/Tauri-v2-24C8DB)
![Electron 35+](https://img.shields.io/badge/Electron-35%2B-47848F)
![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux-informational)
![License](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue)

</div>

---

## What it is

Polar handles checkout, taxes and license keys. **floe** handles
everything that happens inside your app: the activation screen, one
activation per computer, launches that never wait on the network, a quiet
background check that catches revoked keys, moving a key to a new computer,
recovering a computer that lost its license file, and optional **free
trials** that end on Polar's date.

It was built for live-performance video software. In that setting, the one
failure you can't accept is a license check stopping the app during a
show. So the rule is simple: **once a computer is activated, the app always
starts.** Revocations and ended trials take effect at the *next* launch,
never mid-session.

### The name and the logo

A **floe** is a sheet of floating ice. Like an iceberg, most of it sits
below the waterline. That is the idea: **Polar** is the part above the
water that everyone sees (the store, the checkout, the key), and **floe** is
the larger part underneath, everything that happens inside your app. The
logo draws exactly that: the north star (*polar*), the ice above the
waterline, and below it the bigger mass holding a keyhole.

floe brings the earlier, separate Tauri and Electron licensing repositories
and their example apps together in one place.

This repository holds the same licensing system for two desktop frameworks,
with the same behavior, license file format and machine fingerprint:

| | Tauri v2 (Rust) | Electron (JavaScript) |
|---|---|---|
| **Library** | [`packages/tauri-plugin-polar-license`](packages/tauri-plugin-polar-license): a Tauri plugin (Rust crate + TypeScript bindings + drop-in UI) | [`packages/electron-polar-license-package`](packages/electron-polar-license-package): an npm package (main process + preload + drop-in UI) |
| **Minimal example** | [`examples/minimal`](packages/tauri-plugin-polar-license/examples/minimal): one window + the drop-in UI, runs against a local stand-in for Polar | [`examples/minimal`](packages/electron-polar-license-package/examples/minimal): the same for Electron |
| **Full example app** | [`examples/tauri`](examples/tauri): a wgpu voxel renderer, licensed, with its own activation window | [`examples/electron`](examples/electron): the same app ported to Electron + WebGPU, licensed |

Plus two optional Cloudflare Workers, a local stand-in for Polar used by
every test suite, and the project website.

> The example apps are free, open-source demonstrations of the licensing
> flow. Bring your own Polar product and keys to try them.

## Features

- 🔑 **One activation per computer**, enforced by Polar's activation limits
- 🛫 **Launches never wait on the network.** A licensed computer reads a local file and starts immediately, even offline
- 🔍 **Background launch check** that catches revoked, disabled and refunded keys, and never interrupts a running session
- ⏳ **Paid and trial keys.** A free trial product with an expiring key; the app shows *Trial — N days left*, asks for a key at the first launch after Polar's end date (even offline), and upgrades in place when a paid key is entered
- 🎉 **"Activated" popup**: "Thank you!" for a full license, "Your 14-day trial has started" for a trial
- ℹ️ **About window** from the app menu (macOS) or Help menu (Windows/Linux): version, license type, days left, key, computer, last check
- 💻 **"Release this machine"**, so customers can move their key themselves
- ♻️ **Self-recovery** (optional): a computer that lost its license file gets its *own* activation back through a small free Worker
- 📨 **Key delivery** (optional): a key page after checkout and key emails, from the same Worker
- 🛡️ **Cross-product protection.** A key for another of your apps can't unlock this one. Paid vs trial is decided by the key's Polar benefit, never by the key's text
- 🧪 **Tested** against a fake Polar that reproduces real production behavior, in Rust, in Node and in real Electron windows
- 🍎 🪟 🐧 macOS, Windows and Linux

## Repository layout

```
floe/
├── packages/
│   ├── tauri-plugin-polar-license/      Tauri v2 plugin: Rust crate, TypeScript API, drop-in UI, docs,
│   │                                    examples/minimal (smallest app using it)
│   └── electron-polar-license-package/  Electron npm package: core, preload, drop-in UI, docs,
│                                        examples/minimal (smallest app using it)
├── examples/
│   ├── tauri/                           Tauri + wgpu voxel app using the Tauri plugin, licensing walkthrough
│   └── electron/                        Electron + WebGPU port, uses packages/electron-polar-license-package
├── workers/
│   ├── reclaim/                         Cloudflare Worker: lets a computer recover its own activation
│   └── key-delivery/                    Cloudflare Worker: key page after checkout, key emails, + reclaim
├── tools/
│   └── mock-polar.py                    Local stand-in for Polar's license endpoints (all test suites use it)
├── public_website/                      Project website (Cloudflare, via wrangler.jsonc): index.html, example.html, fonts
├── assets/                              Logo (SVG, PNG)
├── package.json                         Repo-wide test scripts (no npm workspaces; see below)
├── wrangler.jsonc                       Cloudflare config for the website (serves ./public_website)
├── CONTRIBUTING.md · SECURITY.md · LICENSE-MIT · LICENSE-APACHE
```

**Why no npm workspaces or Cargo workspace?** Each folder still builds on
its own, exactly as it did as a separate repository. The Electron example
uses its package through a plain `file:` dependency
(`"file:../../packages/electron-polar-license-package"`), which npm links
into `node_modules` and electron-builder copies into the packaged app. That
was verified with a real package build. The Tauri example keeps its own
`[workspace]` table and builds standalone.

**What is still per framework, on purpose:** each library ships its own
drop-in UI (`ui/`) and its own docs, because they are published with the
package and call a different bridge (`invoke` in Tauri,
`window.polarLicense` in Electron).

## How it works

```
                 ┌──────────────────────── POLAR ────────────────────────┐
                 │  Product → License Keys benefit → license key         │
                 │  status · activation limit · activations · expiry     │
                 └───────▲──────────────────────────────▲────────────────┘
      public endpoints   │                              │  your access token
      (no secret needed) │                              │  (never in the app)
                 ┌───────┴─────────┐           ┌────────┴─────────┐
                 │    YOUR APP     │──────────►│  WORKER          │
                 │ activate        │  only on  │  (optional, free)│
                 │ launch check    │  "limit   │  releases THIS   │
                 │ release         │  reached" │  computer's own  │
                 │ license.json    │           │  old activation  │
                 └─────────────────┘           └──────────────────┘
```

| Moment | What happens | Network? |
|---|---|---|
| First launch | The License required window asks for the key. Polar records an **activation** for this computer; the app saves it in `license.json`, bound to this computer's fingerprint, then starts. | Yes, once |
| Every later launch | The app reads `license.json` and starts immediately. | **No** |
| Same launch, in the background | The **launch check** asks Polar whether the activation is still valid. Only a genuine Polar "not found" marks it deactivated, effective at the next launch. Offline or unclear answers change nothing. | If available |
| Trial key | Polar's end date is saved with the activation. The first launch on or after it shows "Your trial has ended". | No |
| Paid key entered on a trial | The paid key replaces the trial; the trial's activation is released. | Yes |
| "Release this machine" | Polar frees the activation first, then the file is deleted. | Yes |
| License file lost | Polar still counts the old activation. The Worker recognizes this computer's activation and frees it, and activation succeeds. | Yes |

**The license file and the fingerprint.** `license.json` lives in the OS
app-data folder. It stores the key, the activation ID, the environment
(sandbox or production), the benefit ID, the computer's name, a SHA-256
hash of the OS machine ID, and for a trial, Polar's `expires_at`. A copied
file does nothing on another computer, because the hash differs. The raw
machine ID is never stored or sent.

**Sandbox and production.** Polar's sandbox and production share nothing:
different organizations, benefit IDs and keys. Every app keeps both ID
sets; dev runs talk to the sandbox and release builds to production, with
explicit switches to test the other.

## How it was ported

The project started as a Tauri v2 app: the *Voxel Feedback Volume*, a wgpu
renderer from the author's Junkpile collection, with a Rust `license.rs`. From
there:

1. **Tauri plugin.** The licensing in `license.rs` was generalized into
   `tauri-plugin-polar-license`: a `Licensing` core with no Tauri
   dependency, a `Builder` with `on_licensed` startup gating, permissions,
   TypeScript bindings and a drop-in UI. The Tauri example itself now uses
   the plugin (its own `license.rs` was removed on 2026-12-12).
2. **Electron package.** The same logic was ported line for line to
   JavaScript (`lib/core.js`), with no Electron in it so it can be tested in
   plain Node. Two things were kept identical on purpose, so the two
   implementations stay interchangeable:
   - **The fingerprint:** SHA-256 of `"polar-license-v1:" + OS machine ID`,
     matching the Rust `machine-uid` + `sha2` code (a test checks the
     formula).
   - **The `license.json` format**, field for field.

   Tauri's pieces map to Electron's like this:

   | Tauri | Electron |
   |---|---|
   | `#[tauri::command]` + capabilities | one `ipcMain` handler, allowed only from main frames |
   | `withGlobalTauri` / `invoke` | a preload registered with `session.registerPreloadScript` exposing `window.polarLicense` via `contextBridge` |
   | `Builder::on_licensed` | `setupPolarLicense({ onLicensed })` |
   | Cargo features / debug vs release | `app.isPackaged`, `POLAR_ENV` (dev only), `build-flags.json` (packaged) |
   | `reqwest` | Electron's `net.fetch` (follows system proxy settings) |
3. **Electron example.** The renderer was ported from wgpu (Rust) to
   **WebGPU** (JavaScript) in its own `BrowserWindow`. wgpu implements the
   WebGPU API, so the port mostly renames calls (`request_adapter` →
   `requestAdapter`, `write_buffer` → `writeBuffer`, …). The three `.wgsl`
   shaders are used unchanged. Real-world details handled: a non-sRGB canvas
   format (the shader applies gamma itself), at most two frames queued (the
   equivalent of wgpu's `Fifo`), no background throttling for projector
   outputs, and WebGPU switches on Linux. Full file-by-file notes:
   [`examples/electron/ELECTRON-PORT.md`](examples/electron/ELECTRON-PORT.md).
4. **Paid and trial keys** were then added to all four in parallel: the
   plugin, the package, and both examples' own UIs (popup, About window,
   upgrade field).

## Installation

### Prerequisites

| Tool | Needed for | Version used in testing |
|---|---|---|
| [Node.js](https://nodejs.org) | Electron package and example, Workers, Tauri CLI | 22 (package requires ≥ 20) |
| [Rust](https://www.rust-lang.org/tools/install) | Tauri plugin and example | 1.97 (plugin MSRV 1.77.2) |
| Tauri system dependencies | Tauri builds ([prerequisites](https://v2.tauri.app/start/prerequisites/)) | Xcode CLT on macOS; WebKitGTK 4.1 on Linux |
| Python 3 | `tools/mock-polar.py` (tests only) | 3.13 |
| A [Polar](https://polar.sh) account | real activations | sandbox and production |
| A [Cloudflare](https://dash.cloudflare.com) account | the optional Workers | free plan |

### Get the code

```bash
git clone https://github.com/schwwaaa/floe.git
cd floe
```

### Use the Tauri plugin in your app

It's on [crates.io](https://crates.io/crates/tauri-plugin-polar-license). In
your app's `src-tauri` folder:

```bash
cargo add tauri-plugin-polar-license
```

That adds `tauri-plugin-polar-license = "0.1.0"` to `src-tauri/Cargo.toml`.
To track the newest unreleased code instead, use the repo:
`tauri-plugin-polar-license = { git = "https://github.com/schwwaaa/floe" }`.

Then follow [the plugin's quick start](packages/tauri-plugin-polar-license/README.md#quick-start):
`Builder` with your Polar IDs, the `polar-license:default` permission, and
the drop-in UI or the TypeScript API.

The TypeScript bindings (`tauri-plugin-polar-license-api`) aren't on npm yet
either. For the typed API, install them from your copy of this repo:

```bash
npm install ~/Projects/floe/packages/tauri-plugin-polar-license @tauri-apps/api
```

The drop-in UI needs no install: copy `ui/polar-license.js` and
`ui/polar-license.css` into your front end.

### Use the Electron package in your app

The package isn't on npm yet. Install it from your copy of this repo, in
your app's folder:

```bash
npm install ~/Projects/floe/packages/electron-polar-license-package
```

Then follow [the package's quick start](packages/electron-polar-license-package/README.md#quick-start):
call `setupPolarLicense()` before `app.whenReady()`, and use the drop-in UI
or `window.polarLicense`.

### Run the examples

Tauri (regular Mac Terminal, from the repo root):

```bash
cd examples/tauri
npm install
npm run dev:metal               # debug build → Polar sandbox
```

Electron:

```bash
cd examples/electron
npm install                     # links packages/electron-polar-license-package
npm run dev:metal               # dev run → Polar sandbox
```

Both open the **License required** window until you add your Polar IDs
(next section).

## Runbook

### 1. Set up Polar (once per app, in sandbox and again in production)

1. **Paid product** with a **License Keys** benefit, **activation limit on**
   (e.g. 1). Polar refuses to activate keys from a benefit without a limit.
2. Optional **free trial product** (price: Free) with a second License Keys
   benefit: **expiration on** (e.g. 14 days) and **activation limit on**.
3. Optional **Custom benefits** with your download links on both products.
   They appear in Polar's confirmation email.
4. Copy the **organization ID** (Settings → General) and each **benefit ID**
   (Benefits → the benefit → the ID in the address bar).

Full guides:
[Polar setup](packages/tauri-plugin-polar-license/docs/polar-setup.md) ·
[Trials](packages/tauri-plugin-polar-license/docs/trials.md).

### 2. Configure

| App | File | Fields |
|---|---|---|
| Tauri example | `examples/tauri/src-tauri/src/license_config.rs` | `SANDBOX` / `PRODUCTION`: `organization_id`, `benefit_id`, `trial_benefit_id`, `reclaim_url`; `SUPPORT_CONTACT` |
| Electron example | `examples/electron/electron/license-config.js` | `SANDBOX` / `PRODUCTION`: `organizationId`, `benefitId`, `trialBenefitId`, `reclaimUrl`; `SUPPORT_CONTACT` |
| Your Tauri app | `Builder` | `.production(org, paid)`, `.production_trial(trial)`, `.sandbox(…)`, `.sandbox_trial(…)` |
| Your Electron app | `setupPolarLicense` | `production(org, paid, { trialBenefitId })`, `sandbox(…)` |

A value that still starts with `PASTE-` counts as empty. **Never change the
bundle identifier, organization ID or benefit IDs after shipping**: every
customer's saved license would stop matching.

### 3. Which Polar each command uses

| Command | Tauri example | Electron example |
|---|---|---|
| `npm run dev:metal` | sandbox | sandbox |
| `npm run dev:metal:production` | production | production |
| `npm run build` | production | production |
| sandbox release build | `npm run tauri build -- --features polar-sandbox` | `npm run build:sandbox` |

### 4. Test

From the repo root:

| Command | What it runs | Expected end |
|---|---|---|
| `npm run test:tauri-plugin` | 34 Rust tests: unit + 24 customer scenarios against a fake Polar | `test result: ok. 24 passed` |
| `npm run test:electron-package` | Node scenarios against `tools/mock-polar.py` | `ℹ pass 7` `ℹ fail 0` |
| `npm run test:electron-package:window` | 34 checks in real Electron windows | `All Electron checks passed.` |
| `npm run test:examples:electron` | the Electron example's wiring | `ℹ pass 6` `ℹ fail 0` |
| `npm run test:examples:tauri` | the Tauri example's scenarios (starts the mock) | `test result: ok. 6 passed` |
| `npm run test:workers` | both Workers | `ALL PASSED` (twice) |
| `npm test` | all of the above except the window test | |

With real Polar, one key covers the whole cycle: activate → relaunch →
relaunch offline → release → activate again → disable (the next launch asks
for a key) → re-enable → activate. **Revoke only at the very end: in Polar a
revoke is permanent.** Trials: activate a key from a 1-day test trial, and
launch again the next day.

### 5. Ship

1. Production IDs filled in; `SUPPORT_CONTACT` is an address you read.
2. Build: `npm run build` in the example (or your app).
3. Test the **packaged** app against the sandbox first (the "sandbox release build" row in step 3).
4. Electron: keep the ASAR integrity fuses on (the example's `package.json`
   does this). macOS without a Developer ID: see the caveats on unsigned builds.
5. Optional: deploy a Worker against **production**
   ([reclaim](workers/reclaim) or [key-delivery](workers/key-delivery/README.md)),
   with `POLAR_BENEFIT_IDS` listing your paid **and** trial benefit IDs.

### 6. Support tasks

| Customer says | Do |
|---|---|
| "New computer" | They click **Release this machine** on the old one, or you release the activation in Polar. |
| "Reinstalled, now it says activated elsewhere" | With the Worker: they paste the key again (it recovers its own activation). Without it: release the old activation in Polar. |
| "My trial ended, I bought it" | They paste the paid key in the License required window or in **About**. |
| "Can I have a few more trial days?" | Set a later `expires_at` on that key with Polar's [update license key](https://polar.sh/docs/api-reference/license_keys/update-license-key) API. The app picks up the new date at its next online launch, or when the key is entered again. Polar re-applies the benefit's expiration if the benefit or the customer's grant is later updated. |
| Refund | A dashboard refund revokes the key. At the customer's next launch with a connection the app notes it; the launch after that shows the License required window. A running session is never interrupted. |

More: [support playbook](packages/tauri-plugin-polar-license/docs/support-playbook.md).

### 7. Troubleshooting

| Symptom | Cause → fix |
|---|---|
| "This build has no Polar IDs yet" | The block this command reads still has `PASTE-` values. `dev:metal` reads **SANDBOX**; `dev:metal:production` and `build` read **PRODUCTION** (table in step 3). |
| "This license key is for a different product" with a trial key | The trial benefit ID isn't set for that environment, or the installed package is older than the trial support. Electron example: the Terminal line `[license] using the … block` shows whether `trialBenefitId` was read. |
| "That license key wasn't recognized" | Sandbox key in a production build, or the reverse. Dev builds say which Polar they use. |
| "Already activated on another computer" | Every activation slot is taken. Release one (step 6). |
| "This license key does not support activations" (developer log) | The benefit has no activation limit. Turn it on in Polar. |
| Electron on Linux: no GPU adapter | WebGPU needs the switches `main.js` adds on Linux; `swiftshader` as the adapter means a CPU fallback. |

## Documentation

| | Tauri | Electron |
|---|---|---|
| Overview and quick start | [README](packages/tauri-plugin-polar-license/README.md), [minimal example](packages/tauri-plugin-polar-license/examples/minimal) | [README](packages/electron-polar-license-package/README.md), [minimal example](packages/electron-polar-license-package/examples/minimal) |
| API | [Rust API](packages/tauri-plugin-polar-license/docs/rust-api.md), [front end](packages/tauri-plugin-polar-license/docs/frontend.md) | [API](packages/electron-polar-license-package/docs/api.md), [drop-in UI](packages/electron-polar-license-package/docs/frontend.md) |
| Paid and trial keys | [trials.md](packages/tauri-plugin-polar-license/docs/trials.md) | [trials.md](packages/electron-polar-license-package/docs/trials.md) |
| Polar setup, caveats, terminology | [polar-setup](packages/tauri-plugin-polar-license/docs/polar-setup.md), [caveats](packages/tauri-plugin-polar-license/docs/caveats.md), [terminology](packages/tauri-plugin-polar-license/docs/terminology.md) | [polar-setup](packages/electron-polar-license-package/docs/polar-setup.md), [caveats](packages/electron-polar-license-package/docs/caveats.md) (+ Electron-specific E1–E7) |
| How it works, testing | [how-it-works](packages/tauri-plugin-polar-license/docs/how-it-works.md), [testing](packages/tauri-plugin-polar-license/docs/testing.md) | [how-it-works](packages/electron-polar-license-package/docs/how-it-works.md), [testing](packages/electron-polar-license-package/docs/testing.md) |
| Example walkthrough | [examples/tauri/LICENSING.md](examples/tauri/LICENSING.md), [DEVELOPER-GUIDE](examples/tauri/DEVELOPER-GUIDE.md) | [examples/electron/LICENSING.md](examples/electron/LICENSING.md), [ELECTRON-PORT](examples/electron/ELECTRON-PORT.md) |
| Workers | [reclaim](packages/tauri-plugin-polar-license/docs/worker.md) | [key delivery](workers/key-delivery/README.md) |

## Security model

- The apps use **only Polar's public license endpoints**. No secret is ever in an app; the Workers hold your access token as an encrypted Cloudflare secret.
- Keys are accepted only for your configured benefit IDs, so they can't cross between your products.
- Only a **genuine Polar "not found"** removes a license. A captive-portal page, proxy error or outage never does.
- Debug builds can be pointed at a local fake Polar; release/packaged builds ignore that setting.
- **Honest limits:** like any client-side check, an app binary can be patched and the license file isn't signed, and a trial's end is compared with the computer's clock. The activation limit and activation tracking are the real controls.

Report vulnerabilities privately: [SECURITY.md](SECURITY.md).

## Credits and attribution

### Services and platforms

| Resource | Used for |
|---|---|
| [Polar](https://polar.sh) | Checkout, taxes, products, License Keys benefits, the public customer-portal license endpoints (activate, validate, deactivate) and the organization API (Workers) |
| [Cloudflare Workers](https://developers.cloudflare.com/workers/) | Hosting the optional reclaim and key-delivery Workers ([limits](https://developers.cloudflare.com/workers/platform/limits/), [pricing](https://developers.cloudflare.com/workers/platform/pricing/)) |
| [Resend](https://resend.com) | Optional key emails from the key-delivery Worker |
| [Cloudflare Workers static assets](https://developers.cloudflare.com/workers/static-assets/) | The project website in `public_website/`, served as the `floe-website` Worker (`wrangler.jsonc`) |

### Polar documentation and source consulted

- [License Keys benefit](https://polar.sh/docs/features/benefits/license-keys) ·
  [Products](https://polar.sh/docs/features/products.md) ·
  [Sandbox](https://polar.sh/docs/integrate/sandbox) ·
  [Customer portal](https://polar.sh/docs/features/customer-portal/introduction.md) ·
  [Refunds](https://polar.sh/docs/features/refunds) ·
  [Discounts](https://polar.sh/docs/features/discounts.md)
- API reference: [activate](https://polar.sh/docs/api-reference/customer-portal/license-keys/activate) ·
  [validate](https://polar.sh/docs/api-reference/customer-portal/license-keys/validate) ·
  [deactivate](https://polar.sh/docs/api-reference/license_keys/deactivate-license-key) ·
  [get license key](https://polar.sh/docs/api-reference/license_keys/get-license-key) ·
  [update license key](https://polar.sh/docs/api-reference/license_keys/update-license-key) ·
  [create refund](https://polar.sh/docs/api-reference/refunds/create-refund.md) ·
  [license keys API (Mintlify mirror)](https://www.mintlify.com/polarsource/polar/api-reference/license-keys)
- [polarsource/polar](https://github.com/polarsource/polar) (server source, `server/polar/license_key/service.py`): read to confirm how
  Polar answers expired keys (activate → 403 "License key has expired.",
  checked before the activation limit; validate → 404 ResourceNotFound),
  which the fake Polar reproduces.
- Behavior not in the docs (revoke is permanent, disable is reversible,
  activations of a revoked key keep counting, sandbox email delivery) was
  observed in real sandbox and production testing in November 2026 and is
  tagged **[Tested]** in the caveats.

### Frameworks and runtimes

| Project | Used in |
|---|---|
| [Tauri](https://tauri.app) v2 ([`tauri`](https://crates.io/crates/tauri), [`tauri-build`](https://crates.io/crates/tauri-build), [`tauri-plugin`](https://crates.io/crates/tauri-plugin), [`@tauri-apps/api`](https://www.npmjs.com/package/@tauri-apps/api), [`@tauri-apps/cli`](https://www.npmjs.com/package/@tauri-apps/cli)) | Tauri plugin and example (example pinned to 2.11.5) |
| [Electron](https://www.electronjs.org) | Electron package and example (tested with 45.4.1; package requires ≥ 35 for `session.registerPreloadScript`) |
| [electron-builder](https://www.electron.build) | Packaging the Electron example (26.18.0), including [`@electron/fuses`](https://www.npmjs.com/package/@electron/fuses) for ASAR integrity |
| [wgpu](https://wgpu.rs) ([crate](https://crates.io/crates/wgpu)) | The Tauri example's renderer (29.0.4) |
| [WebGPU](https://www.w3.org/TR/webgpu/) and [WGSL](https://www.w3.org/TR/WGSL/) | The Electron example's renderer; the WGSL shaders shared by both examples |
| [Node.js](https://nodejs.org) built-in test runner (`node:test`) | Electron package and example tests |
| [Python](https://www.python.org) `http.server` | `tools/mock-polar.py` |
| [TypeScript](https://www.typescriptlang.org) | The Tauri plugin's front-end bindings |

### Rust crates

[`serde`](https://crates.io/crates/serde) / [`serde_json`](https://crates.io/crates/serde_json) (license file and API JSON) ·
[`reqwest`](https://crates.io/crates/reqwest) with rustls (HTTPS to Polar) ·
[`sha2`](https://crates.io/crates/sha2) (machine fingerprint hash) ·
[`machine-uid`](https://crates.io/crates/machine-uid) (OS machine ID) ·
[`gethostname`](https://crates.io/crates/gethostname) (computer name shown in Polar) ·
[`thiserror`](https://crates.io/crates/thiserror) ·
[`log`](https://crates.io/crates/log) ·
[`tiny_http`](https://crates.io/crates/tiny_http) (the Rust fake Polar in tests) ·
[`bytemuck`](https://crates.io/crates/bytemuck) and [`pollster`](https://crates.io/crates/pollster) (example renderer).
Each is used under its own license; see the crate pages.

### Algorithms, fonts and design

- **Date handling** (`expires_at`) uses Howard Hinnant's public-domain
  [`days_from_civil` / `civil_from_days` algorithms](https://howardhinnant.github.io/date_algorithms.html),
  so the Rust code needs no date crate.
- **Fonts** on the website: [Geist and Geist Mono](https://github.com/vercel/geist-font)
  (Vercel, in collaboration with basement.studio), under the
  [SIL Open Font License 1.1](https://openfontlicense.org); license text in
  `public_website/fonts/OFL-Geist.txt`.
- **Badges** by [Shields.io](https://shields.io).
- **Logo** (`assets/logo.svg`): an original mark made for this project: an
  iceberg under the north star, with a keyhole in the ice below the
  waterline (see "The name and the logo"). Its monochrome, thin-line geometric
  style is a nod to the look of Polar's [brand](https://polar.sh/brand);
  the mark itself, its accent color and its construction are not Polar's,
  and the project is not affiliated with Polar.

### People and tools

- Concept, design direction, real-world Polar testing and the Junkpile
  voxel renderer: **schwwaaa**.
- Developed with AI assistance from **Claude** (Anthropic): code, tests,
  documentation and the logo, reviewed and tested by the author.

*Not affiliated with Polar Software Inc. "Polar" is their trademark;
"Tauri" and "Electron" belong to their respective projects.*

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Run `npm test` from the repo root
before opening a PR.

## License

Licensed under either of [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE),
at your option. The website fonts are under the SIL Open Font License 1.1.
