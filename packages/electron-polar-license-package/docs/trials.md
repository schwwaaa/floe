# Paid and trial keys

The package can accept two kinds of key for the same app:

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
3. [Configure the package](#3-configure-the-package)
4. [What the app shows](#4-what-the-app-shows)
5. [An About menu item](#5-an-about-menu-item)
6. [Exact rules](#6-exact-rules)
7. [Caveats](#7-caveats)
8. [Testing a trial](#8-testing-a-trial)

## 1. How it works

**Paid or trial is decided by the benefit, never by the key's text.** Every
Polar license key belongs to exactly one benefit. When a key is activated,
Polar's reply says which benefit it belongs to. The package compares that ID
with the two IDs you configured:

| The key's benefit is… | The package reports | Accepted? |
|---|---|---|
| your paid benefit ID | `kind: "paid"` | yes |
| your trial benefit ID | `kind: "trial"` | yes (if a trial benefit is configured) |
| anything else | – | no: "for a different product", and the slot is given back |

A key prefix such as `TRIAL-` is only for people reading the key. The package
ignores it.

**The trial's end date comes from Polar.** When you turn on *Expiration* on a
License Keys benefit, Polar stamps each key with an `expires_at` date (for a
one-time product: N days after the checkout). Polar returns that date when
the key is activated, and the package saves it in `license.json` next to the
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

## 3. Configure the package

Pass the trial benefit ID in the third argument of `production()` /
`sandbox()`:

```js
const { setupPolarLicense, production, sandbox } = require("electron-polar-license-package");

setupPolarLicense({
  production: production("PROD-ORG-ID", "PROD-PAID-BENEFIT-ID", { trialBenefitId: "PROD-TRIAL-BENEFIT-ID" }),
  sandbox: sandbox("SANDBOX-ORG-ID", "SANDBOX-PAID-BENEFIT-ID", { trialBenefitId: "SANDBOX-TRIAL-BENEFIT-ID" }),
  onLicensed: async () => { await startEngine(); },
});
```

An empty ID or a `PASTE-…` placeholder turns trials off. The same works for
`createLicensing({ environment })` (`environment.trialBenefitId`).

## 4. What the app shows

`polarLicense.getStatus()` (and `license.status()` in the main process) has
four fields for this:

| Field | Paid computer | Trial computer | Trial ended |
|---|---|---|---|
| `licensed` | `true` | `true` | `false` |
| `kind` | `"paid"` | `"trial"` | `null` |
| `expiresAt` | `null` | Polar's date, ISO 8601 | `null` |
| `trialDaysLeft` | `null` | whole days, rounded up (`14` right after activating a 14-day trial) | `null` |
| `trialEnded` | `false` | `false` | `true` |
| `deactivated` | `false` | `false` | `false` (an ended trial isn't "deactivated") |
| `previousKey` | `null` | `null` | the ended trial's masked key |

The **drop-in UI** uses them:

- **Gate:** "License required" normally; **"Trial ended / Your trial has
  ended"** when `trialEnded` is true, with *Status: Trial ended* in its
  details block.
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

After any successful activation (gate or panel), the launch-check message
becomes "Activated with Polar.", as in tauri-plugin-polar-license.

## 5. An About menu item

Desktop apps usually show the license in **About**. The panel is designed to
be that window: wire a native menu item to `PolarLicenseUI.openPanel()`.

```js
const { app, Menu } = require("electron");

function showAbout() {
  win.show();
  win.focus();
  win.webContents.executeJavaScript("PolarLicenseUI.openPanel()").catch(() => {});
}
const about = { label: `About ${app.getName()}…`, click: showAbout };

if (process.platform === "darwin") {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: app.getName(), submenu: [about, { type: "separator" }, { role: "services" }, { type: "separator" },
      { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" }, { role: "quit" }] },
    { role: "editMenu" },   // keep it: without Edit, ⌘V doesn't paste into the key field
    { role: "windowMenu" },
  ]));
} else {
  win.setMenu(Menu.buildFromTemplate([{ label: "Help", submenu: [about] }]));
}
```

The example app (`electron-polar-license-example`, `electron/main.js →
buildMenu`) shows a complete version with its own About window.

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
  free product, and the package can't tell two people from one person with
  two email addresses.
- **Clock on the Polar side.** Polar compares `expires_at` with its own
  clock; the package compares with the computer's. If they disagree by a few
  minutes around the end, the stricter of the two applies at that launch.
- **Changing the benefit's expiration changes all its keys.** Use a separate
  benefit for short test trials.

## 8. Testing a trial

The fake Polar (`tools/mock-polar.py` at the repo root) has trial keys `TRIAL-KEY` and
`TRIAL-KEY-2` (14 days from when the mock first sees them), and seller
actions `POST /mock/expire` and `/mock/set-expiry`. `createLicensing({ clock })`
(tests only) sets the "launch" time, so a test can launch on day 10 or after
the end without waiting. See `trial_scenarios_against_mock_polar` in
`test/core.test.js`, and the trial checks in `npm run test:electron`.

With real Polar: buy your 1-day test trial product, activate, and launch
again the next day: the gate says "Your trial has ended". Then enter a paid
key.
