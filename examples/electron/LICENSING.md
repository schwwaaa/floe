# Polar licensing — how it works and how to test it

The Electron version of the Tauri app's `LICENSING.md`. The licensing
behavior is identical; only the files and commands changed. Parts 2–4 are
the same walkthrough with Electron paths.

---

## Part 1 — How it works

### The rule: activate once, never block, re-check quietly

| Moment | Behavior |
|---|---|
| First launch | The **License required** window asks for a key. Polar activates it; the app saves `license.json` and starts the renderer. |
| Every later launch | The package reads `license.json` and starts the renderer immediately, offline included. |
| Background check at launch | Asks Polar whether the activation is still valid. Only a genuine Polar 404 marks it deactivated. The session in progress keeps running; the **next launch** shows the License required window. Offline or unclear results change nothing. |
| Release this machine | Deactivates in Polar, deletes `license.json`, quits. |
| Limit reached on the same computer | The app calls the Worker's `/api/reclaim`, which releases only activations stamped with this computer's fingerprint, then retries. |

### The files

| File | In the Tauri app | Job |
|---|---|---|
| `electron/license-config.js` | `license_config.rs` | Your Polar IDs (paid, and optionally trial), Worker address, support contact. The only file you edit. |
| `electron-polar-license-package` (npm package) | `license.rs` | Activate, launch check, release, reclaim, `license.json`. |
| `electron/main.js` | `main.rs` | Start-up: licensed → open the renderer window, then check in the background. The commands the page calls (`app_info` for About). The menu with **About…** (`buildMenu`). |
| `src/app.js`, `src/index.html` | same | The License required window, the "Activated" popup, the About window and the License card. |

### The gate

The renderer window is only ever opened by `main.js`, and only after the
license check passed: at launch from `license.json`, or right after
activation. That's the same gate as Tauri's `start_renderer()`. Everything
runs inside the one Electron program.

### The session status

The background check can finish a moment after launch, before the controls
page has asked whether the computer is licensed. If it found a revocation,
the page would see "not licensed" and show the License required window over
a renderer window that's already running. So `main.js` keeps the status this
session started with (`sessionStatus`) and answers `license_status` from it
for the whole session. The revocation shows at the next launch, which is the
rule.

### Where license.json lives

`~/Library/Application Support/com.schwwaaa.junkpile.wgpu.voxel.feedback.volume.electron/`

That's the Tauri app's folder name plus `.electron`, so the two apps never
share a file: they may be sold as different products (different benefit
IDs), and one would overwrite the other's activation.

### What this does NOT do (by your choice)

- No periodic checks, no mid-session checks, no lockouts.
- A computer that never goes online keeps working, even after a revoke.

---

## Part 2 — Create the product in the Polar sandbox

Do this in a **web browser**. The dashboard's exact labels may differ
slightly from what's written here.

1. Go to **https://sandbox.polar.sh** and sign in. The sandbox is separate
   from your real Polar account, so you may need to create an organization
   there.
2. Go to **Products → New product**.
   - Name: `Voxel Feedback Volume`
   - Pricing: **one-time**, any price (for example $10). It's fake money.
3. In that product's **Benefits** section, create a new benefit of type
   **License Keys**:
   - **Activation limit: ON, set to 1.** This is required: Polar refuses
     activation (403) on keys whose benefit has no activation limit.
   - **Allow customers to deactivate: ON.** This lets a buyer free their
     slot from the Polar customer portal.
   - Expiration: **none**. Usage limit: **none**.
   - Save it and make sure it's attached to the product.
4. Copy two IDs:
   - **Organization ID**: Settings → General.
   - **Benefit ID**: open the License Keys benefit. The ID is in the page
     URL or behind a copy-ID button.
5. Buy the product yourself: open the product's checkout link and pay with
   Stripe's test card **4242 4242 4242 4242**, any future expiry date, and
   any CVC. **Don't rely on Polar's email or customer portal for the key**:
   in testing, the portal never showed it, and the sandbox only emails
   members of your organization. Set up the key-delivery page
   (`workers/key-delivery/README.md` in this repo) so every buyer sees their key on screen
   straight after paying.

**If you get stuck:** the most common problems are (a) no activation limit
on the benefit, which shows the "revoked, disabled, expired, or … no
activation limit" message, and (b) production IDs pasted into a sandbox
build or the other way round, which shows "key wasn't found".

---

## Part 3 — Run it on your Mac

Everything below happens in the **regular Mac Terminal app**, not a
Claude Code session.

**Step 1.** Clone or unzip the `polar-license` repo wherever your projects
live. Then move into its `examples/electron` folder (replace the path with
yours):

```
cd ~/Projects/polar-license/examples/electron
```

**Step 2.** Open `electron/license-config.js` in your editor. In the
`SANDBOX` block, replace `PASTE-SANDBOX-ORGANIZATION-ID` and
`PASTE-SANDBOX-BENEFIT-ID` with the two IDs from Part 2, step 4. Keep the
quotes. Also set `SUPPORT_CONTACT` at the top of the file. Save the file.

**Step 3.** Install Electron and the packaging tools:

```
npm install
```

Expected: ends with something like `added 283 packages`. Electron also
downloads its own binary (about 100 MB) the first time.

**Step 4.** Launch it:

```
npm run dev:metal
```

Expected, within a few seconds: **only the controls window** opens, with
the "Activate this machine" popup and the line "Test build — talking to
the Polar sandbox". **No renderer window yet.** The Terminal shows
`[license] Polar: sandbox; license folder: …`.

If the popup instead says *"This build has no Polar IDs yet"*, Step 2
wasn't saved.

**Step 5.** Paste your sandbox key → **Activate**.
Expected: "Contacting Polar…", then the popup disappears, the renderer window ("… · Renderer") opens, and the License card at the bottom of the controls
shows your Mac's name, the masked key, and `sandbox`.

**Step 6.** Check the Polar side: in the sandbox dashboard, find the
customer or license key. It shows **1 activation**, labelled with your
Mac's name.

**Step 7.** Quit the app (close the controls window), then relaunch it:

```
npm run dev:metal
```

Expected: no popup; the renderer opens straight away.

**Step 8. Offline test.** Turn Wi-Fi off and relaunch with the same command.
Expected: no popup; the renderer opens. Turn Wi-Fi back on.

**Step 9. Activation limit test.** Quit the app. Delete the local file
*without* releasing, which mimics using the same key on a second computer:

```
rm ~/Library/Application\ Support/com.schwwaaa.junkpile.wgpu.voxel.feedback.volume.electron/license.json
```

Relaunch with `npm run dev:metal`, paste the same key, and click Activate.
Expected: red message *"This license key is already activated on another
computer…"*. That confirms the 1-machine limit works.

To recover, release the old activation from the Polar sandbox (open the
license key in the dashboard and deactivate its activation, or use the
customer portal). Then click Activate again. It succeeds.

**Step 10. Revoke test.** With the app activated, revoke the key in the
Polar sandbox dashboard. Then quit and relaunch:

```
npm run dev:metal
```

Expected: the renderer opens normally with **no popup**. A few seconds
later the License card says *"This license has been deactivated. The app
keeps working until you close it; next time it opens, it will ask for a
license key."* The Terminal also prints `[license] launch re-check: Revoked`.
Quit and relaunch once more: now the popup appears. Entering the same key
says *"This license key has been deactivated."* **A revoke is permanent:**
setting the key back to active, or rotating it, doesn't revive it (tested in
production). For a temporary block, use **Disable** instead; re-enabling a
disabled key makes it work again. See caveat C4 in electron-polar-license-package's
`docs/caveats.md`.

**Step 11. Offline re-check test.** With a valid activation, turn Wi-Fi
off and launch. Expected: renderer opens; the License card says *"License
not checked this time (no connection). Nothing changed."*

**Step 12. Release test.** In the License card, click **Release this
machine** and then click again to confirm. Expected: "Released. Quitting…",
then the app closes. In Polar, the activation count drops to 0. Relaunching
shows the popup again.

**Optional — the automated tests.** One Terminal window, in the app folder
(it starts and stops the stand-in Polar itself):

```
npm test
```

Expected, at the end: `ℹ pass 7` and `ℹ fail 0`. These are the five tests
from the Tauri app's `cargo test`, ported one for one, plus two new ones:
the renderer commands give the Tauri commands' errors, and `APP_ID`
matches `package.json`.

---

## Part 3b — Test against PRODUCTION Polar (free, no card)

This runs the app in development mode but talks to **real** Polar. Use it
with a free product or a 100% discount code, so nothing is charged.

**Step 1. Browser (polar.sh — production, not sandbox).** Copy two IDs:
- **Organization ID**: Settings → General.
- **Benefit ID**: open the License Keys benefit attached to your product.
  Check that it has **Activation limit: ON, 1** and **Allow customers to
  deactivate: ON**.

**Step 2. Editor.** Open `electron/license-config.js`. In the
**`PRODUCTION`** block (not `SANDBOX`), replace
`PASTE-PRODUCTION-ORGANIZATION-ID` and `PASTE-PRODUCTION-BENEFIT-ID` with the
two IDs. Keep the quotes. Save.

**Step 3. Browser, private/incognito window.** Open the product's checkout
link. Use an email that is **not** linked to your Polar account (e.g. a
spare Gmail), so you're a real customer. Enter your 100% code.
- If the total is **$0 and no card is asked for**, complete the checkout.
- If it **asks for a card**, stop; don't enter one.

**Step 4. Check where the key shows up** (this is the real test of Polar):
- The inbox of the email you used: is there an email with the key or a PDF
  containing it?
- The customer portal, `polar.sh/<your-org-slug>/portal`: sign in with that
  email and look for the key.

Write down where you found it (or that you didn't).

**Step 5. Terminal**, in the app folder:

```
npm run dev:metal:production
```

Expected: the controls window opens with the "Activate this machine"
popup. There's **no** "Test build — talking to the Polar sandbox" line,
because this run talks to production. Any sandbox activation from earlier
does **not** carry over, so the popup appearing is correct.

**Step 6.** Paste the production key and click **Activate**.
Expected: the renderer window opens. The License card shows your Mac's
name and `production`.

**Step 7. Browser.** In production Polar, open the license key: it shows
**1 activation** labelled with your Mac's name.

Everything in Part 3 (relaunch, offline, revoke, release) works the same way
here. Just use `npm run dev:metal:production` instead of `npm run dev:metal`.

## Part 3c — Paid and trial keys

### How it works

The app accepts keys from **two** License Keys benefits: your paid product's
(`benefitId`) and, optionally, your free trial product's
(`trialBenefitId`). Which one a key belongs to is decided by the benefit ID
Polar reports when the key is activated, never by the key's text (a
`TRIAL-` prefix is cosmetic).

- **Trial key:** Polar returns its end date (`expires_at`), which is saved in
  `license.json`. Each launch compares it with the computer's clock **at
  launch**: before the end → licensed, *Trial — N days left*; on or after →
  the License required window says **"Your trial has ended"**. This works
  offline and never ends a running session.
- **Paid key:** no end date. Once activated, the app starts offline forever.
- **Upgrading:** while on a trial, paste the paid key into **About & license**
  (app menu → About…). The paid key replaces the trial, and the trial's
  activation is released in Polar. A typo leaves the trial as it was.
- **The launch check** (online) also catches a trial you shorten in Polar,
  and saves a new date if you extend one.

What the app shows:

| Where | Paid key | Trial key |
|---|---|---|
| Popup after activating | **Thank you!** · License: Full license | **Your 14-day trial has started** · License: Trial — 14 days left · Trial ends: the date |
| License card | License: Full license · Expires: Never | License: Trial — N days left · Expires: the date |
| **About** (app menu, or the card's *About & license…* button) | version, Status, License, Expires, Key, This computer, Activated, Server, Last check | the same, plus a field to enter the full license key |
| License required window after the end | – | **Trial ended / Your trial has ended**, Status: Trial ended |

The About item is in the **app menu** on macOS (the app's name in the menu bar → About Junkpile
wgpu Voxel Feedback Volume…) and in a **Help** menu on Windows and Linux.

### Set up the trial in Polar

In the Polar dashboard (browser), in the sandbox first:

**Step 1.** **Benefits → Create Benefit → Type: License Keys.**
Description `14-day trial key`. Turn on **Expiration: 14 days** and
**Activation limit: 1** (Polar refuses to activate keys from a benefit
without an activation limit).

**Step 2.** **Products → New Product**, name `… – Free Trial`, pricing
**Free**. Attach the trial benefit (and your download-link Custom benefits).

**Step 3.** Copy the trial benefit's ID (Benefits → the benefit → the ID in
the address bar).

**Step 4.** For a short end-to-end test, repeat steps 1–3 with a second
benefit set to **1 day** on a second free product. Don't shorten the real
trial benefit: changing its expiration changes every key already issued.

**Step 5.** If you run the key-delivery Worker, add the trial benefit ID to
`POLAR_BENEFIT_IDS` in `workers/key-delivery/config.env`, comma-separated
(`"PAID-ID,TRIAL-ID"`), and run `./deploy.sh` again.

### Configure

In `electron/license-config.js`, in the `SANDBOX` block, replace
`PASTE-SANDBOX-TRIAL-BENEFIT-ID` with the trial benefit ID from Step 3 (keep
the quotes). Leave the placeholder to turn trials off: trial keys are then
refused as "a different product".

### Test it

All in the **regular Mac Terminal**, in the project folder.

**Step 1.** Launch:

```
npm run dev:metal
```

Expected: the License required window.

**Step 2.** Check out your trial product in a private browser window, copy
the trial key from the email, paste it, click **Activate**.
Expected: the popup **"Your 14-day trial has started"**, *License: Trial —
14 days left*, and the end date. Click **Continue**: the renderer runs and
the License card says *Trial — 14 days left*.

**Step 3.** Open **About** from the app menu (the app's name in the menu bar → About…).
Expected: the About window with *License: Trial — 14 days left*, the end
date, and a field for the full license key.

**Step 4.** Paste a **paid** key into that field → **Activate full license**.
Expected: About closes and the popup says **"Thank you!"**, *License: Full
license*. In Polar, the trial key shows 0 activations and the paid key 1.

**Step 5.** (1-day test trial) On a second computer or after **Release this
machine**, activate a key from the 1-day product, quit, and launch again the
next day.
Expected: the License required window says **"Your trial has ended"**, with
*Status: Trial ended*. Paste a paid key to continue.

The automated tests cover all of this against the local mock: the electron-polar-license-package tests (`npm test` and `npm run test:electron` in that repo); this repo's `npm test` checks the About menu wiring and the config shape.

## Part 4 — Going live

1. Recreate the product and the License Keys benefit (activation limit 1)
   in **production** Polar at https://polar.sh.
2. Put the production IDs and your Worker address in the `PRODUCTION`
   block of `electron/license-config.js`.
3. Optional: test the real app against the sandbox first:
   `npm run build:sandbox`. The app is in `dist/` (a `.dmg` on macOS).
4. Final build: `npm run build`. This one talks to production.
5. On macOS, check the signature once (the build has no Developer ID, so
   it's ad-hoc signed; see README → Building):
   `codesign --verify --deep --strict dist/mac-arm64/*.app`
   Expected: no output.

## Part 5 — Reusing it in another Electron app

Install the package and copy the wiring from this app:

1. Install the package from your copy of this repo (it isn't on npm yet), from the other app's folder:
   `npm install ~/Projects/polar-license/packages/electron-polar-license-package`
2. Copy `electron/license-config.js` and fill in that app's IDs.
3. In the main file, before `app.whenReady()`, call `setupPolarLicense()`
   the way `electron/main.js` does, with `onLicensed` starting whatever
   needs a license.
4. In the page, either use the package's drop-in License required window
   (`ui/polar-license.js` and `.css` in the package) or your own UI on
   `window.polarLicense`, as `src/app.js` does.
5. Set `APP_ID` and `SUPPORT_CONTACT`.
