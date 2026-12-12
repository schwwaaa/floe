# Paid and trial keys

The plugin can accept two kinds of key for the same app:

- **Paid keys**, from your paid product's License Keys benefit. They never
  expire, so a paid computer keeps working offline indefinitely.
- **Trial keys**, from a second License Keys benefit on a **free trial
  product**, with an expiration set in Polar (for example 14 days). They work
  exactly like paid keys until Polar's expiry date, then the app asks for a
  key at the next launch.

Trials are optional. Without a trial benefit configured, nothing changes.

## Contents

1. [How it works](#1-how-it-works)
2. [Set up the trial in Polar](#2-set-up-the-trial-in-polar)
3. [Configure the plugin](#3-configure-the-plugin)
4. [What the app shows](#4-what-the-app-shows)
5. [An About menu item](#5-an-about-menu-item)
6. [Exact rules](#6-exact-rules)
7. [Caveats](#7-caveats)
8. [Testing a trial](#8-testing-a-trial)

## 1. How it works

**Paid or trial is decided by the benefit, never by the key's text.** Every
Polar license key belongs to exactly one benefit. When a key is activated,
Polar's reply says which benefit it belongs to. The plugin compares that ID
with the two IDs you configured:

| The key's benefit is… | The plugin reports | Accepted? |
|---|---|---|
| your paid benefit ID | `kind: "paid"` | yes |
| your trial benefit ID | `kind: "trial"` | yes (if a trial benefit is configured) |
| anything else | – | no: "for a different product", and the slot is given back |

A key prefix such as `TRIAL-` is only for people reading the key. The plugin
ignores it.

**The trial's end date comes from Polar.** When you turn on *Expiration* on a
License Keys benefit, Polar stamps each key with an `expires_at` date (for a
one-time product: N days after the checkout). Polar returns that date when
the key is activated, and the plugin saves it in `license.json` next to the
activation.

**The end is checked against the computer's clock, at launch.** Every launch
reads `license.json` (no network, as always) and compares the saved
`expires_at` with the time the app started:

- before the end date → licensed, `trialDaysLeft` counts down;
- on or after it → not licensed; the gate opens and says **"Your trial has
  ended"**.

Because the date is saved, **the trial ends even if the computer stays
offline**. Because the comparison uses the launch time, **a trial never ends
in the middle of a session**: a show that starts before the end date runs to
the end.

**The launch check still runs.** While online, the background check asks
Polar about the activation as before. Polar itself refuses expired keys
(`404 "License key has expired."`), so a trial you shorten in the dashboard
ends at the next launch too. A trial you **extend** is picked up: the new
date is saved, and a computer whose trial had already ended can enter the
same key again and keep its activation.

**Upgrading is entering the paid key.** While on a trial, `activate(paidKey)`
activates the paid key, saves it in place of the trial, and releases the
trial's activation in Polar (best effort). A typo or a refused key leaves the
trial untouched. On a paid computer, entering a key does nothing (`activate`
returns the current status), so a stray trial key can't downgrade it.

## 2. Set up the trial in Polar

Do this in the sandbox first, then again in production (they share nothing).

1. **Benefits → Create Benefit → Type: License Keys.**
   - **Description:** e.g. `14-day trial key` (customers see this at checkout).
   - **Prefix:** optional, e.g. `TRIAL` (cosmetic).
   - **Expiration: on, 14 days** (or your trial length). This is what ends the trial.
   - **Activation limit: on, 1.** Required: Polar refuses to activate keys
     from a benefit without an activation limit ("This license key does not
     support activations"), exactly like the paid benefit ([C3](caveats.md#c3-every-key-needs-an-activation-limit)).
2. **Products → New Product**, e.g. `My App – Free Trial`, **pricing: Free**.
   Attach the trial License Keys benefit (and, if you like, Custom benefits
   with your download links: they appear in the confirmation email).
3. Copy the trial benefit's ID (Benefits → the benefit → the ID in the URL /
   copy button).
4. If you run the [reclaim Worker](worker.md), add the trial benefit ID to
   `POLAR_BENEFIT_IDS` (comma-separated) and redeploy, so a trial computer
   that lost its license file can recover it too.

For a quick end-to-end test of the experience, make a second trial benefit
with a **1-day** expiration on a separate free product. Don't shorten the
real trial benefit for testing: changing a benefit's expiration changes every
key already issued from it.

## 3. Configure the plugin

```rust
tauri_plugin_polar_license::Builder::new()
    .production("POLAR-ORG-ID", "PAID-BENEFIT-ID")
    .production_trial("TRIAL-BENEFIT-ID")              // optional
    .sandbox("SANDBOX-ORG-ID", "SANDBOX-PAID-BENEFIT-ID")
    .sandbox_trial("SANDBOX-TRIAL-BENEFIT-ID")         // optional
    .use_sandbox(cfg!(debug_assertions))
    .on_licensed(|app| open_main_window(app)) // returns Result<(), String>
    .build()
```

Without the Tauri builder (`Licensing` on its own):

```rust
let env = Environment::production("ORG-ID", "PAID-BENEFIT-ID").with_trial("TRIAL-BENEFIT-ID");
```

An empty ID or a `PASTE-…` placeholder turns trials off.

## 4. What the app shows

`getStatus()` (and the Rust `LicenseStatus`) has four fields for this:

| Field | Paid computer | Trial computer | Trial ended |
|---|---|---|---|
| `licensed` | `true` | `true` | `false` |
| `kind` | `"paid"` | `"trial"` | `null` |
| `expiresAt` | `null` | Polar's date, ISO 8601 | `null` |
| `trialDaysLeft` | `null` | whole days, rounded up (`14` right after activating a 14-day trial) | `null` |
| `trialEnded` | `false` | `false` | `true` |

The **drop-in UI** uses them:

- **Gate:** "License required" normally; **"Trial ended / Your trial has
  ended"** when `trialEnded` is true.
- **Activated popup** (new): after a key is accepted, either
  **"Thank you!"** with *License: Full license*, or **"Your 14-day trial has
  started"** with *License: Trial — 14 days left* and the end date. Turn it
  off with `confirmActivation: false`, or show it yourself with
  `PolarLicenseUI.showActivated(status)`.
- **Panel:** a *License* row (*Full license* / *Trial — 9 days left*), a
  *Trial ends* row on trials, an optional *Version* row (`appVersion`), and,
  on a trial, a field to **enter the full license key**, which upgrades in
  place and shows the "Thank you!" popup.

New launch-check messages: *"Trial confirmed: 9 days left."* and *"Your trial
has ended. The app keeps working until you close it; next time it opens, it
will ask for a license key."*

New error kind: **`expired`** — "This license key has expired. If it was a
trial key, the trial is over: paste the license key from your purchase to
keep using the app." (Polar refuses to activate a key past its date.)

## 5. An About menu item

Desktop apps usually show the license in **About**. The panel is designed to
be that window: wire a native menu item to `PolarLicenseUI.openPanel()`.

```rust
use tauri::menu::{MenuBuilder, MenuItem, SubmenuBuilder};

// In Builder::menu (macOS: app menu) or window.set_menu (Windows/Linux: Help).
let about = MenuItem::with_id(app, "about", "About My App…", true, None::<&str>)?;
// …add `about` to a submenu, then:
.on_menu_event(|app, event| {
    if event.id() == "about" {
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.set_focus();
            let _ = w.eval("PolarLicenseUI.openPanel()");
        }
    }
})
```

On macOS, if you replace the default menu, keep an **Edit** submenu
(undo/redo/cut/copy/paste/select all): without it, ⌘V doesn't paste into the
license key field. The example app (`tauri-plugin-polar-license-example`,
`src-tauri/src/main.rs → build_menu`) shows a complete version.

## 6. Exact rules

| Situation | Result |
|---|---|
| Trial key activated | `kind: "trial"`, `expiresAt` saved, `trialDaysLeft` from Polar's date |
| Launch before the end date | licensed (no network needed) |
| Launch on/after the end date, online or offline | gate: "Your trial has ended" |
| End date passes during a session | the session keeps running; gate at the next launch |
| Launch check, Polar says expired | marked; message "Your trial has ended…"; gate next launch |
| You extend the trial in Polar | launch check saves the new date; an ended computer can re-enter the same key (same activation) |
| You shorten/expire it in Polar | launch check marks it; the next launch says "Your trial has ended" |
| Paid key entered on a trial | upgrade: paid key saved, trial activation released |
| Typo / refused key on a trial | error shown; the trial stays |
| Any key entered on a paid computer | no change |
| Trial key, no trial benefit configured | `wrongProduct`; the slot is given back |
| `license.json` from before trials existed | loads as paid (no `expires_at`) |

## 7. Caveats

- **The trial clock is the computer's clock.** Offline, someone who sets
  their clock back can stretch a trial. Whenever the computer is online at
  launch, Polar's own expiry check catches it. Like every client-side check,
  this keeps honest people honest; it isn't DRM.
- **A new email gets a new trial.** Polar issues a key per checkout of the
  free product, and the plugin can't tell two people from one person with
  two email addresses.
- **Clock on the Polar side.** Polar compares `expires_at` with its own
  clock; the plugin compares with the computer's. If they disagree by a few
  minutes around the end, the stricter of the two applies at that launch.
- **Changing the benefit's expiration changes all its keys.** Use a separate
  benefit for short test trials.

## 8. Testing a trial

The fake Polar in `tests/common/` issues expiring keys
(`issue_expiring`), moves its clock (`set_now`) and changes dates
(`set_expiry`). `Licensing::with_clock(unix_seconds)` (hidden, tests only)
sets the "launch" time, so a test can launch on day 10 or day 15 without
waiting. See the trial scenarios at the end of `tests/scenarios.rs`.

With real Polar: buy your 1-day test trial product, activate, and launch
again the next day: the gate says "Your trial has ended". Then enter a paid
key.
