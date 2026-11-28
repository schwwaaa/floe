<div align="center">

# electron-polar-license-example

**A complete, GPU-heavy Electron app licensed with [Polar.sh](https://polar.sh) license keys —
licensed the way a desktop app needs to be, and never at the cost of a launch.**

![Electron](https://img.shields.io/badge/Electron-45-47848F)
![WebGPU](https://img.shields.io/badge/WebGPU-WGSL-005A9C)
![Polar](https://img.shields.io/badge/Polar.sh-license%20keys-0062FF)
![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux-informational)

</div>

---

This repository is a real application, not a toy: a WebGPU renderer that
evolves a 3D voxel feedback volume on the GPU, built entirely in Electron.
It is free and open source. Licensing is wired in end to end, from key entry
to the first frame:

- the **License required** window, with the computer's licensing details,
- one-time activation per computer,
- offline-safe launches,
- a quiet background check against Polar,
- **Release this machine**, so users move their own key,
- an optional **Cloudflare Worker** that shows users their key after
  checkout, emails it, and lets a computer recover its own activation.

The renderer window and the GPU start **only once the license is valid**.

All licensing comes from
[`electron-polar-license-package`](https://github.com/schwwaaa/polar-license/tree/main/packages/electron-polar-license-package),
an npm package for Electron (Electron has no plugin system, so it's a
package rather than a plugin like the Tauri version). This app is its
reference implementation, and the Electron counterpart of
[`tauri-plugin-polar-license-example`](https://github.com/schwwaaa/polar-license/tree/main/examples/tauri).

## Features

- 🔑 **One-time activation per computer**, enforced by Polar's activation limits
- 🛫 **Never blocks a launch.** Licensed launches read a local file and start instantly, even offline
- 🔍 **Background launch check** that catches revoked, disabled and refunded keys, and never interrupts a running session
- 🪟 **License required window** showing Status, This computer, Key, Activated, Server and Last check
- ⏳ **Paid and trial keys** (optional): keys from a free trial product show as *Trial — N days left*; the trial ends at the first launch after Polar's end date, even offline, never mid-session; pasting a paid key upgrades in place → [LICENSING.md, Part 3c](LICENSING.md#part-3c--paid-and-trial-keys)
- ℹ️ **About window** from the app menu (macOS) or Help menu (Windows/Linux): version, *Full license* or *Trial — N days left*, key, computer, last check
- 🎉 **"Activated" popup** after a key is accepted: "Thank you!" or "Your 14-day trial has started"
- 💻 **"Release this machine"**, so users can move their key to a new computer themselves
- ♻️ **Self-recovery** (optional): a computer that lost its license file gets its *own* activation back
- 📨 **Key delivery** (optional): a key page after checkout, and key emails, from the same free Worker
- 🛡️ **Cross-product protection.** A key for another of your apps can't unlock this one
- 🔒 **Tamper-resistant build.** Electron's ASAR integrity fuses stop a modified app from starting
- 🧪 **Tested** against a local mock of Polar, plus Worker tests
- 🍎 🪟 🐧 macOS, Windows and Linux

## How it works

```
                 ┌──────────────────────── POLAR ────────────────────────┐
                 │  Product → License Keys benefit → license key         │
                 │  status · activation limit · activations              │
                 └───────▲──────────────────────────────▲────────────────┘
      public endpoints   │                              │  your access token
      (no secret needed) │                              │  (never in the app)
                 ┌───────┴─────────┐           ┌────────┴──────────────┐
                 │     THE APP     │──────────►│  polar-key-delivery   │
                 │ activate        │  only on  │  (Cloudflare Worker)  │
                 │ launch check    │  "limit   │  /thanks  key page    │
                 │ release         │  reached" │  /keys    key emails  │
                 │ license.json    │           │  /api/reclaim         │
                 └─────────────────┘           └───────────────────────┘
```

| Moment | What happens | Network? |
|---|---|---|
| First launch | The **License required** window asks for the key. Polar records an activation for this computer; the app saves `license.json`, bound to this computer, and opens the renderer. | Yes, once |
| Every launch | The app reads `license.json` and opens the renderer immediately. | **No** |
| In the background | The app asks Polar whether the activation is still valid. Only a genuine Polar "not found" (revoked, disabled, expired or released) marks it deactivated: the session in progress keeps running, and the next launch shows the License required window. Offline or unclear results change nothing. | If available |
| Changing computers | **Release this machine** frees the activation in Polar and quits. | Yes |
| License file lost | Polar still counts the old activation. The Worker recognizes this computer's activation and frees it, and activation succeeds. | Yes |

All licensing runs in Electron's **main process**, inside
`electron-polar-license-package`. The app wires it up with one call in
[`electron/main.js`](electron/main.js):

```js
const { setupPolarLicense } = require("electron-polar-license-package");
const config = require("./license-config");

const license = setupPolarLicense({
  production: config.PRODUCTION,
  sandbox: config.SANDBOX,
  useSandbox: environment.name === "sandbox",   // picked by license-config.js
  supportContact: config.SUPPORT_CONTACT,
  onLicensed: () => startRenderer(),            // at launch when licensed, or right after activation
});
```

The package registers its own preload, so the controls page gets
`window.polarLicense` (`getStatus`, `activate`, `release`,
`getLaunchCheck`). The windows run sandboxed, with no Node.js. The renderer
window is created only by `onLicensed`, so it never opens without a valid
license.

Full walkthrough: [LICENSING.md](LICENSING.md).

## Quick start

### 1. Polar (once per environment)

Create a product with a **License Keys** benefit and turn its **activation
limit** on. Note your **organization ID** and the **benefit ID**. Do this in
the sandbox (`sandbox.polar.sh`) for testing and again in production
(`polar.sh`): the two share nothing. Offering a free trial? Also create a
free product with a second License Keys benefit that has an expiration and
an activation limit.
→ [Step-by-step Polar setup](LICENSING.md#part-2--create-the-product-in-the-polar-sandbox)

### 2. Configure

Everything licensing-related you edit is in **one file**,
[`electron/license-config.js`](electron/license-config.js):

```js
const SUPPORT_CONTACT = "support@yourapp.com";

const SANDBOX = {
  name: "sandbox",
  apiBase: "https://sandbox-api.polar.sh",
  organizationId: "PASTE-SANDBOX-ORGANIZATION-ID",
  benefitId: "PASTE-SANDBOX-BENEFIT-ID",
  trialBenefitId: "PASTE-SANDBOX-TRIAL-BENEFIT-ID", // optional: free trial product
  reclaimUrl: "",
};

const PRODUCTION = {
  name: "production",
  apiBase: "https://api.polar.sh",
  organizationId: "PASTE-PRODUCTION-ORGANIZATION-ID",
  benefitId: "PASTE-PRODUCTION-BENEFIT-ID",
  trialBenefitId: "PASTE-PRODUCTION-TRIAL-BENEFIT-ID",
  reclaimUrl: "https://polar-key-delivery.<you>.workers.dev",
};
```

`trialBenefitId` is optional: the License Keys benefit of a free trial
product (with an expiration). Leave the placeholder to turn trials off.
→ [LICENSING.md, Part 3c](LICENSING.md#part-3c--paid-and-trial-keys)

Replace each `PASTE-…` value entirely with your ID. A value that still
starts with `PASTE-` counts as empty.

### 3. Run

`npm install` links
[`electron-polar-license-package`](../../packages/electron-polar-license-package)
from this repo (`package.json` → `"electron-polar-license-package": "file:../../packages/electron-polar-license-package"`),
so the example always runs the package code next to it.

```bash
npm install
npm run dev:metal               # Polar sandbox
npm run dev:metal:production    # Polar production
```

| Command | Talks to | Build |
|---|---|---|
| `npm run dev:metal` (or `npm run dev`) | Polar **sandbox** | development |
| `npm run dev:metal:production` (or `npm run dev:production`) | Polar **production** | development |
| `npm run build` | Polar **production** | packaged app in `dist/` |
| `npm run build:sandbox` | Polar **sandbox** | packaged app in `dist/` |

There is no compile step: Electron picks the GPU API itself (Metal on macOS,
Direct3D on Windows, Vulkan on Linux). Sandbox runs say *"Test build —
talking to the Polar sandbox."* in the License required window. At startup
the terminal shows which settings file and which Polar block were loaded:

```
[license] settings file: …/electron/license-config.js
[license] using the PRODUCTION block: organizationId read (36 characters), benefitId read (36 characters)
[license] Polar: production; license folder: …
```

### 4. Key delivery and recovery (optional)

Deploy [`workers/key-delivery/`](../../workers/key-delivery/README.md) to Cloudflare's
free Workers plan with `./deploy.sh` (bash, curl and python3; no Wrangler).
Give it a Polar access token with `checkouts:read`, `customers:read`,
`benefits:read` and `license_keys:read`, then:

- set your Polar checkout's **Success URL** to
  `https://polar-key-delivery.<you>.workers.dev/thanks?checkout_id={CHECKOUT_ID}`
- put the Worker's address in `reclaimUrl`

## What users see

| Situation | Message |
|---|---|
| Typo / unknown key | That license key wasn't recognized. Check that you pasted the whole key. |
| Key for another of your products | This license key is for a different product… |
| Key active on another computer | This license key is already activated on another computer… click "Release this machine"… |
| Key revoked or disabled | This license key has been deactivated. |
| Ended trial key entered again | This license key has expired. If it was a trial key, the trial is over: paste the license key from your purchase to keep using the app. |
| Trial key accepted | (popup) Your 14-day trial has started |
| Paid key accepted | (popup) Thank you! |
| Launch after the trial's end | (License required window) Your trial has ended |
| No internet at activation | Couldn't connect to the license server. Check your internet connection and try again. |

Each message ends with *"Need help? Contact &lt;SUPPORT_CONTACT&gt;."* Polar's
raw replies never reach users; they go to the terminal as `[license] …`
lines.

## Testing

```bash
npm test                                      # licensing scenarios against a local mock of Polar
cd ../../workers/key-delivery && node test/run.mjs    # Worker
```

`npm test` checks this app's wiring: the package loads, the config blocks
have the shape the package expects, renderer commands are validated, and the
app ID matches, and the About menu is wired. It ends with `ℹ pass 6` and `ℹ fail 0`. The licensing
scenarios themselves (activation, revoke, offline, release, reclaim, against
a local mock of Polar) are the package's tests.

With real Polar, one key covers the whole cycle: activate → relaunch →
relaunch offline → release → activate again → disable (next launch asks for a
key) → re-enable → activate. **Revoke only at the very end**: in Polar a
revoke is permanent. Full checklist: [LICENSING.md, Part 3](LICENSING.md#part-3--run-it-on-your-mac).

## Before you ship

1. **Fill in production IDs** and point `reclaimUrl` at a **production** Worker.
2. **Never change the app ID, organization ID or benefit ID after shipping.** Every user's saved license would stop matching.
3. **Revoke is permanent; disable is reversible.** Use *disable* for anything temporary.
4. **Sandbox and production share nothing.** A production key in a sandbox build is "not recognized".
5. **Sign and notarize** the macOS build so users don't hit Gatekeeper warnings. Unsigned, it is re-signed ad hoc and opens via *Open Anyway*; check it with `codesign --verify --deep --strict dist/mac-arm64/*.app`.

## Security model

- The app uses **only Polar's public license endpoints**. No secret is built into it.
- Your Polar **access token lives only in the Worker**, as an encrypted Cloudflare secret.
- Keys are accepted **only for your benefit ID**, so they can't cross between your products.
- `license.json` is **bound to the computer** (SHA-256 of the OS machine ID); a copied file doesn't work elsewhere.
- Only a **genuine Polar "not found"** deactivates a license. A captive-portal page, proxy error or outage never does.
- **Packaged apps fix their Polar environment at build time** and ignore `POLAR_ENV` and test-server overrides.
- The packaged app is protected by Electron's **ASAR integrity** and **onlyLoadAppFromAsar** fuses (macOS and Windows), with `runAsNode`, `NODE_OPTIONS` and inspector arguments disabled.
- **Honest limits:** like every client-side license check, the app can be patched. The activation limit is your real control.

## Where the license is stored

| OS | Folder |
|---|---|
| macOS | `~/Library/Application Support/<appId>/license.json` |
| Windows | `%APPDATA%\<appId>\license.json` |
| Linux | `~/.config/<appId>/license.json` |

`<appId>` is `build.appId` in [`package.json`](package.json), also set as
`APP_ID` in [`electron/main.js`](electron/main.js).

## Platform notes

Chromium enables WebGPU by default on macOS and Windows. On **Linux** the app
adds `--enable-unsafe-webgpu` and `--enable-features=Vulkan`. The controls
panel shows the GPU adapter in use; `swiftshader` means Chromium fell back to
CPU rendering.

## Documentation

| Document | Covers |
|---|---|
| [LICENSING.md](LICENSING.md) | How it works, Polar setup, sandbox and production testing, paid and trial keys (Part 3c), going live, reusing it in another app |
| [ELECTRON-PORT.md](ELECTRON-PORT.md) | How the Tauri + wgpu app became Electron + WebGPU, file by file |
| [workers/key-delivery/README.md](../../workers/key-delivery/README.md) | The Worker: deploy, key page, emails, recovery, troubleshooting |
| [VOXEL-GUIDE.md](VOXEL-GUIDE.md) | The renderer |

## Related

- [`electron-polar-license-package`](https://github.com/schwwaaa/polar-license/tree/main/packages/electron-polar-license-package): the npm package this app runs on
- [`tauri-plugin-polar-license`](https://github.com/schwwaaa/polar-license): the Tauri v2 plugin
- [`tauri-plugin-polar-license-example`](https://github.com/schwwaaa/polar-license/tree/main/examples/tauri): this app in Tauri with a native wgpu renderer

---

<div align="center">

Not affiliated with Polar Software Inc.

</div>
