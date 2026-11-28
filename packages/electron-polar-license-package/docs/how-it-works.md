# How it works

This page explains what happens inside the package, so you can reason about
it when something goes wrong. The behavior is the same as
tauri-plugin-polar-license's; what differs is how Electron is built.

**Package, not plugin.** Tauri has a plugin system (a plugin registers with
the app and declares permissions). Electron doesn't: an Electron app is
Node.js plus Chromium, and anything that extends it is an ordinary npm
package that uses Electron's own APIs. This package uses three of them:
`ipcMain` (the license commands), `session.registerPreloadScript` (its
preload) and `net.fetch` (calls to Polar).

## The three places code runs

An Electron app runs your code in three places, and licensing touches all
three:

| Place | What it can do | What the package puts there |
|---|---|---|
| **Main process** (Node.js) | Files, network, starting programs, creating windows | `setupPolarLicense()`: the license file, all Polar calls, `onLicensed` |
| **Preload** (runs in each page before the page's own scripts) | Talk to the main process over IPC; expose a small API to the page | `preload.js`: `window.polarLicense` |
| **Page** (your HTML) | Nothing outside the page, when `sandbox` and `contextIsolation` are on | The gate and panel (`ui/`), or your own UI |

The page can't read files or reach Polar itself, and it shouldn't: that
keeps the logic where a page script can't change it. When the page calls
`polarLicense.activate(key)`:

```
page                 preload                       main process
────                 ───────                       ────────────
polarLicense         ipcRenderer.invoke(           ipcMain.handle("polar-license")
  .activate(key) ──►   "polar-license",        ──►   → licensing.activate(key)
                       {command:"activate"})          → Polar /activate
                                                      → write license.json
                                                      → onLicensed(status)
                                                 ◄── { ok: true, value: status }
            ◄── resolves with status
```

Errors travel back as `{ ok: false, error: { kind, message } }`, and the
preload throws that `{ kind, message }` object, so the page gets the
customer-ready message, not Electron's "Error invoking remote method…"
wrapper.

**Why the package registers its own preload.** A window has one `preload`
setting, and it's usually already your app's. Electron 35 added
`session.registerPreloadScript`, which adds another preload to every page
of a session. The package uses it, so you don't edit your preload. That's
why `setupPolarLicense()` must run before your first window opens (caveat
E4).

## Launch, step by step

1. `setupPolarLicense()` runs (top of your main file). It picks the Polar
   environment and registers the IPC handler.
2. The app becomes ready. The package registers its preload, then reads
   `license.json`. **No network.**
3. **Licensed:** `onLicensed(status)` runs right away. Then the launch check
   starts in the background.
4. **Not licensed:** nothing starts. Your page shows the gate.
5. The launch check calls Polar's `/validate` with the saved key and
   activation ID:
   - **200** → `confirmed`.
   - **404 with `"error": "ResourceNotFound"`** → the key was revoked,
     disabled or expired, or the activation was released. The file is
     marked `"revoked": true` (kept, not deleted; see below) → state
     `deactivated`. The session keeps running.
   - **Anything else** (offline, timeout, a captive Wi-Fi page, a proxy
     error, a Polar outage, a 404 without that JSON) → `offline`. Nothing
     changes. Only a genuine Polar "not found" can ever remove a license.
6. Next launch: the file says revoked → not licensed → the gate shows
   "Deactivated".

## The session status

Between steps 3 and 5 there's a race: the launch check can finish before
your page has loaded and asked for the status. If the page read the file at
that moment, it would see "revoked" and show the gate over an app that is
already running, breaking the rule that a revocation only applies at the
next launch.

So the package freezes the status when the session becomes licensed (at
launch or on activation), and `getStatus()` returns that frozen status for
the rest of the session. The file on disk is updated immediately; only
what the page sees waits for the next launch. (Caveat E6.)

## Activation

1. Reject placeholders (`PASTE-…` IDs) and empty keys before any network
   call.
2. If this computer has a **revoked** record for the **same** key, ask Polar
   whether that old activation is valid again (a re-enabled key). If so,
   reuse it.
3. `POST /activate` with the key, the organization ID, this computer's name
   as `label`, and `meta: { machine: <fingerprint>, app_version }`.
4. **403 "limit reached"** → if a `reclaimUrl` is set, ask the Worker to
   release activations of this key whose `meta.machine` equals **this**
   computer's fingerprint, then activate once more. Another computer's
   activation never matches, so it's never released.
5. **200** but the key's `benefit_id` isn't this app's → deactivate it
   again straight away (so the customer doesn't lose the slot) and say
   "different product".
6. **200** → write `license.json` (temp file + rename), freeze the session
   status, call `onLicensed`.

## Release

`POST /deactivate` first; delete `license.json` only after Polar answers 204
(or 404: already released). A failed network call never strands an
activation slot.

## Revoked records are kept

When the launch check finds a revocation, the record stays in the file
with `"revoked": true`. If the seller re-enables the key, the same computer
can reuse its own activation (step 2 above) instead of hitting its own old
activation as "limit reached".

## The fingerprint

```
fingerprint = lowercase hex( SHA-256( "polar-license-v1:" + raw OS machine ID ) )
```

The raw ID is read exactly as the Rust `machine-uid` crate (0.5) reads it,
so this package and tauri-plugin-polar-license produce the same string:

| OS | Source |
|---|---|
| macOS | `ioreg -rd1 -c IOPlatformExpertDevice`, the `IOPlatformUUID` line: what's after the last `=`, quotes and spaces stripped |
| Windows | `HKLM\SOFTWARE\Microsoft\Cryptography` → `MachineGuid` (64-bit registry view) |
| Linux | `/var/lib/dbus/machine-id`, or `/etc/machine-id` if it's missing; trimmed |

If none can be read, the raw ID is `unknown-machine`. Only the hash is
stored or sent to Polar.

## license.json

```json
{
  "version": 1,
  "environment": "production",
  "organization_id": "…",
  "benefit_id": "…",
  "key": "…",
  "display_key": "****-E304DA",
  "activation_id": "…",
  "label": "Cyruss-MacBook-Pro",
  "machine": "<64 hex characters>",
  "activated_at": "2026-11-19T04:12:00Z",
  "revoked": false,
  "expires_at": "2026-12-03T04:12:00Z"
}
```

`expires_at` is only there for keys with an end date (trial keys). A record
counts only when `version`, `environment`, `organization_id` **and**
`machine` match this build and this computer, and `benefit_id` is this app's
paid or trial benefit. A file copied to another computer therefore does
nothing there.

## Paid and trial keys

`benefit_id` decides the kind: the paid benefit → `kind: "paid"`, the trial
benefit → `kind: "trial"`. A trial's `expires_at` is compared with the time
the app **launched**: on or after it, the record no longer counts
(`trialEnded: true`) and the gate says "Your trial has ended". This works
offline and never ends a running session. Entering a paid key on a trial
replaces the record and releases the trial's activation. Full rules:
[trials.md](trials.md).

## Which Polar

| Run | Polar |
|---|---|
| Dev run (`app.isPackaged` false) | sandbox |
| Dev run with `POLAR_ENV=production` | production |
| Packaged app | production (`POLAR_ENV` ignored) |
| Any run with `useSandbox: true` / `false` | sandbox / production |

`POLAR_API_BASE_OVERRIDE` (point at a test server) and the `LICENSE_TEST_*`
variables also work in dev runs only.
