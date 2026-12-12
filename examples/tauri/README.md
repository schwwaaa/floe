<div align="center">

# tauri-plugin-polar-license-example

**A complete, GPU-heavy Tauri v2 app sold with [Polar.sh](https://polar.sh) license keys —
licensed the way a paid desktop app needs to be, and never at the cost of a launch.**

![Tauri v2](https://img.shields.io/badge/Tauri-v2-24C8DB)
![Rust](https://img.shields.io/badge/Rust-wgpu-orange)
![Polar](https://img.shields.io/badge/Polar.sh-license%20keys-0062FF)
![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux-informational)

</div>

---

This repository is a real application, not a toy: a Rust + wgpu renderer that
evolves a 3D voxel feedback volume on the GPU. Licensing is wired in end to
end, from checkout to the first frame:

- the **License required** window, with the computer's licensing details,
- one-time activation per computer,
- offline-safe launches,
- a quiet background check against Polar,
- **Release this machine**, so customers move their own key,
- an optional **Cloudflare Worker** that shows customers their key after
  checkout, emails it, and lets a computer recover its own activation.

The renderer window and the GPU start **only once the license is valid**.

It is the reference implementation for
[`tauri-plugin-polar-license`](https://github.com/schwwaaa/floe).

## Features

- 🔑 **One-time activation per computer**, enforced by Polar's activation limits
- 🛫 **Never blocks a launch.** Licensed launches read a local file and start instantly, even offline
- 🔍 **Background launch check** that catches revoked, disabled and refunded keys, and never interrupts a running session
- 🪟 **License required window** showing Status, This computer, Key, Activated, Server and Last check
- ⏳ **Paid and trial keys** (optional): keys from a free trial product show as *Trial — N days left*; the trial ends at the first launch after Polar's end date, even offline, never mid-session; pasting a paid key upgrades in place → [LICENSING.md, Part 3c](LICENSING.md#part-3c--paid-and-trial-keys)
- ℹ️ **About window** from the app menu (macOS) or Help menu (Windows/Linux): version, *Full license* or *Trial — N days left*, key, computer, last check
- 🎉 **"Activated" popup** after a key is accepted: "Thank you!" or "Your 14-day trial has started"
- 💻 **"Release this machine"**, so customers can move their key to a new computer themselves
- ♻️ **Self-recovery** (optional): a computer that lost its license file gets its *own* activation back
- 📨 **Key delivery** (optional): a key page after checkout, and key emails, from the same free Worker
- 🛡️ **Cross-product protection.** A key bought for another of your apps can't unlock this one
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
| First launch | The **License required** window asks for the key. Polar records an activation for this computer; the app saves `license.json`, bound to this computer, and starts the renderer. | Yes, once |
| Every launch | The app reads `license.json` and starts immediately. | **No** |
| In the background | The app asks Polar whether the activation is still valid. Only a genuine Polar "not found" (revoked, disabled, expired or released) marks it deactivated: the session in progress keeps running, and the next launch shows the License required window. Offline or unclear results change nothing. | If available |
| Changing computers | **Release this machine** frees the activation in Polar and quits. | Yes |
| License file lost | Polar still counts the old activation. The Worker recognizes this computer's activation and frees it, and activation succeeds. | Yes |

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
[`src-tauri/src/license_config.rs`](src-tauri/src/license_config.rs):

```rust
pub const SUPPORT_CONTACT: &str = "support@yourapp.com";

pub const SANDBOX: PolarEnvironment = PolarEnvironment {
    name: "sandbox",
    api_base: "https://sandbox-api.polar.sh",
    organization_id: "PASTE-SANDBOX-ORGANIZATION-ID",
    benefit_id: "PASTE-SANDBOX-BENEFIT-ID",
    trial_benefit_id: "PASTE-SANDBOX-TRIAL-BENEFIT-ID", // optional: free trial product
    reclaim_url: "",
};

pub const PRODUCTION: PolarEnvironment = PolarEnvironment {
    name: "production",
    api_base: "https://api.polar.sh",
    organization_id: "PASTE-PRODUCTION-ORGANIZATION-ID",
    benefit_id: "PASTE-PRODUCTION-BENEFIT-ID",
    trial_benefit_id: "PASTE-PRODUCTION-TRIAL-BENEFIT-ID",
    reclaim_url: "https://polar-key-delivery.<you>.workers.dev",
};
```

`trial_benefit_id` is optional: the License Keys benefit of a free trial
product (with an expiration). Leave the placeholder to turn trials off.
→ [LICENSING.md, Part 3c](LICENSING.md#part-3c--paid-and-trial-keys)

### 3. Run

```bash
npm install
npm run dev:metal               # Polar sandbox
npm run dev:metal:production    # Polar production
```

| Command | Talks to | Build |
|---|---|---|
| `npm run dev:metal` | Polar **sandbox** | debug (macOS) |
| `npm run dev:metal:production` | Polar **production** | debug (macOS) |
| `npm run dev:vulkan` / `dev:dx12` / `dev:gl` | Polar **sandbox** | debug (other GPU backends) |
| `npm run build` | Polar **production** | release |
| `npm run tauri build -- --features polar-sandbox` | Polar **sandbox** | release |

Sandbox builds say *"Test build — talking to the Polar sandbox."* in the
License required window. Every licensing event prints a `[polar-license] …` line in
the terminal.

### 4. Key delivery and recovery (optional)

Deploy [`workers/key-delivery/`](../../workers/key-delivery/README.md) to Cloudflare's
free Workers plan with `./deploy.sh` (bash, curl and python3; no Wrangler).
Give it a Polar access token with `checkouts:read`, `customers:read`,
`benefits:read` and `license_keys:read`, then:

- set your Polar checkout's **Success URL** to
  `https://polar-key-delivery.<you>.workers.dev/thanks?checkout_id={CHECKOUT_ID}`
- put the Worker's address in `reclaim_url`

## What customers see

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
raw replies never reach customers; they go to the terminal as `[polar-license] …`
lines.

## Testing

```bash
python3 ../../tools/mock-polar.py &                 # local stand-in for Polar (run from examples/tauri)
npm run tauri dev -- --features polar-mock          # the app against it (GOOD-KEY, TRIAL-KEY)
(cd ../../packages/tauri-plugin-polar-license && cargo test)   # licensing scenarios
cd ../../workers/key-delivery && node test/run.mjs   # Worker
```

With real Polar, one key covers the whole cycle: activate → relaunch →
relaunch offline → release → activate again → disable (next launch asks for a
key) → re-enable → activate. **Revoke only at the very end**: in Polar a
revoke is permanent. Full checklist: [LICENSING.md, Part 3](LICENSING.md#part-3--run-it-on-your-mac).

## Before you ship

1. **Fill in production IDs** and point `reclaim_url` at a **production** Worker.
2. **Never change the app identifier, organization ID or benefit ID after shipping.** Every customer's saved license would stop matching.
3. **Revoke is permanent; disable is reversible.** Use *disable* for anything temporary.
4. **Sandbox and production share nothing.** A production key in a sandbox build is "not recognized".
5. **Sign and notarize** the macOS build so customers don't hit Gatekeeper warnings.

All caveats, each with its impact: [DEVELOPER-GUIDE.md, section 6](DEVELOPER-GUIDE.md#6-caveats-and-their-impact-on-you).

## Security model

- The app uses **only Polar's public license endpoints**. No secret is compiled into it.
- Your Polar **access token lives only in the Worker**, as an encrypted Cloudflare secret.
- Keys are accepted **only for your benefit ID**, so they can't cross between your products.
- `license.json` is **bound to the computer** (SHA-256 of the OS machine ID); a copied file doesn't work elsewhere.
- Only a **genuine Polar "not found"** deactivates a license. A captive-portal page, proxy error or outage never does.
- **Honest limits:** like every client-side license check, the binary can be patched. The activation limit is your real control.

## Where the license is stored

| OS | Folder |
|---|---|
| macOS | `~/Library/Application Support/<identifier>/license.json` |
| Windows | `%APPDATA%\<identifier>\license.json` |
| Linux | `~/.local/share/<identifier>/license.json` |

`<identifier>` is the `identifier` in [`src-tauri/tauri.conf.json`](src-tauri/tauri.conf.json).

## Documentation

| Document | Covers |
|---|---|
| [LICENSING.md](LICENSING.md) | How it works, Polar setup, sandbox and production testing, paid and trial keys (Part 3c), going live, reusing it in another app |
| [DEVELOPER-GUIDE.md](DEVELOPER-GUIDE.md) | Polar terminology, the full process, walkthroughs, caveats |
| [workers/key-delivery/README.md](../../workers/key-delivery/README.md) | The Worker: deploy, key page, emails, recovery, troubleshooting |
| [VOXEL-GUIDE.md](VOXEL-GUIDE.md) | The renderer |

## Related

- [`tauri-plugin-polar-license`](https://github.com/schwwaaa/floe): the same licensing as a reusable Tauri v2 plugin

---

<div align="center">

Not affiliated with Polar Software Inc.

</div>
