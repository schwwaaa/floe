# Polar licensing — how it works and how to test it

This app now asks for a Polar license key **once per computer**. The
licensing is floe's Tauri plugin, `tauri-plugin-polar-license` (in
`../../packages/`), the same one FRED uses; this app only supplies its IDs
(`license_config.rs`) and its own windows. It never
asks again, never waits on the internet to start, and never interrupts a
running session. At each launch it quietly re-checks with Polar in the
background. Only a clear "this key was revoked" answer from Polar does
anything, and that takes effect at the *next* launch.

---

## Part 1 — How it works

### The rule: activate once, never block, re-check quietly

```
First launch                         Every launch after that
────────────                         ───────────────────────
controls window opens                controls window opens
  └─ popup: "Activate this machine"    └─ Rust reads license.json
user pastes key                           ├─ made by this build's Polar world?
  └─ Rust → Polar /activate               ├─ for this app's benefit?
       ├─ 404 → "key wasn't found"        └─ on this computer?
       ├─ 403 → "active on another          all yes → renderer starts
       │         computer"                  (NO network call)
       └─ 200 → save license.json
               start renderer window
```

### The launch re-check (background, never blocking)

```
renderer is ALREADY running ──► Rust → Polar /validate (key + activation ID)
                                  ├─ 200 → "License confirmed."
                                  ├─ 404 ResourceNotFound
                                  │    (revoked, disabled, expired, released)
                                  │    → mark license.json revoked
                                  │    → this session keeps running
                                  │    → popup appears at the NEXT launch
                                  └─ anything else: offline, timeout, Polar
                                     outage, hotel Wi-Fi login page, a 404
                                     that isn't from Polar → nothing changes
```

The result appears on the License card a few seconds after launch. Polar
answers 404 `ResourceNotFound` for revoked, disabled, and expired keys, and
for released activations. The code only acts when the reply is a JSON body
whose `error` is exactly `ResourceNotFound`. That way a stray 404 from a
Wi-Fi login page or a proxy can never remove someone's license.

### Why the gate lives in Rust, not just the HTML

The app has **two windows**. `controls` is the HTML page.
`renderer` is a native wgpu window that `main.rs` creates. A popup in HTML
alone would cover the controls, but the renderer would still run. So the renderer
window is created by `start_renderer()` in `main.rs`, which the plugin calls
(its `on_licensed` hook) only when the license is good: at startup if this
computer is already activated, or right after a successful activation.

The network call also happens in Rust because the page's security policy
(`default-src 'self'` in `tauri.conf.json`) stops the HTML from talking to
any outside site. That restriction stays in place.

### The files

| File | Role |
|---|---|
| `src-tauri/src/license_config.rs` | **The only file you edit per app.** Sandbox + production organization and benefit IDs (paid, and optionally trial). Its `plugin()` function hands them to the plugin. |
| `../../packages/tauri-plugin-polar-license` | The plugin: activate, launch re-check, release, save/load `license.json`. In your own apps, add it with `cargo add tauri-plugin-polar-license`. |
| `src-tauri/capabilities/default.json` | Lets the controls window call the plugin's commands (`polar-license:default`). |
| `src-tauri/src/main.rs` | Registers the plugin with `start_renderer` as its `on_licensed` hook; commands `quit_app` and `app_info`; builds the menu with **About…** (`build_menu`). |
| `src/index.html`, `app.js`, `style.css` | The License required window, the "Activated" popup, the About window and the License card. `poll()` only starts after the license is good. |
| `../../tools/mock-polar.py` | A local stand-in for Polar (shared by the whole repo). Build with `--features polar-mock` to use it. |

### Details worth understanding

- **Sandbox and production Polar are separate.** They have different
  organization IDs, different products, and different keys. A debug build
  (`npm run dev:metal`) talks to the sandbox. A release build
  (`npm run build`) talks to production. The saved file records which world
  created it, so a sandbox activation never unlocks a production build.
- **The benefit ID stops cross-app unlocking.** All your apps share one
  Polar organization. Without checking the benefit ID, a key bought for
  app A would unlock app B. If someone enters a valid key for another
  product, the app releases that activation straight away so the buyer
  doesn't lose the slot.
- **Machine binding.** `license.json` stores a SHA-256 hash of the OS
  machine ID. A copied file on another computer doesn't match, so that
  computer shows the popup. The raw machine ID is never sent to Polar.
- **Main thread.** macOS only lets windows and Metal surfaces be created
  on the main thread. The plugin's `activate` command runs in the
  background, so it calls `on_licensed` (and so `start_renderer`) on the
  main thread with `run_on_main_thread`.
- **Safe saving.** The file is written to `license.json.tmp` and then
  renamed, so a crash can't leave a half-written file. When releasing,
  the local file is deleted only after Polar confirms. A failed release
  never leaves the activation slot used up on Polar with no file on the
  machine to release it.
- **The local test server is a build feature, not a setting.** Only a
  build made with `--features polar-mock` talks to `127.0.0.1:8787`, so
  nobody can point a shipped app at a fake "always yes" server.

### Messages customers see

Every message is plain and only mentions things that exist in the app. Each
ends with *"Need help? Contact <SUPPORT_CONTACT>."* Set that address in
`license_config.rs`; it's currently `schwwaaa@gmail.com`. Polar's raw
replies never reach the customer. They're printed in the Terminal as
`[polar-license] …` lines, for you.

| Situation | Message |
|---|---|
| Typo / unknown key | That license key wasn't recognized. Check that you pasted the whole key. |
| Key for another of your products | This license key is for a different product… |
| Key active on another computer | This license key is already activated on another computer. Each key works on a limited number of computers at a time. To move it here, open the app on the other computer and click "Release this machine" in the License section, then try again. |
| Key revoked by you | This license key has been deactivated. |
| No internet at activation | Couldn't connect to the license server. Check your internet connection and try again. |

### Revoked keys keep their record

When the launch check finds a key revoked, the app **marks** its saved
license as revoked instead of deleting it. The saved activation ID is what
lets the same Mac reuse its own activation if you reinstate the key.
Without it, the Mac would be blocked by its own old activation and see the
"another computer" message.

### Reclaim: a computer gets its own activation back

**The problem.** The app's proof that a slot is *its own* is the
activation ID in `license.json`. If that file is lost while Polar still
counts the activation, the same computer is refused with "activation limit
reached": it's blocked by itself. Ways the file gets lost:

- app data deleted (by the user or a cleaner app)
- the app uninstalled and reinstalled
- the OS reinstalled

**How reclaim fixes it.** At activation, the app stores a hashed machine ID
in the activation's metadata in Polar (`meta.machine`). When an activation
attempt gets "limit reached", the app asks your key-delivery Worker
(`/api/reclaim`) to release activations on that key **whose machine ID
matches this computer**. Then it activates once more, automatically. The
customer just sees it work.

- **A different computer** has a different machine ID, so nothing is
  released. It still gets the "another computer" message, and the first
  computer stays licensed.
- **A revoked key** is never reclaimed. The Worker checks the key first, and
  the customer sees "This license key has been deactivated."
- **Worker not set up or unreachable:** the app behaves exactly as without
  reclaim (the "another computer" message).

The Worker does this because it needs your Polar access token to list a
key's activations. That token must never be inside the app.

**What it covers on each OS.** It depends only on the machine ID staying
the same:

| What happened | macOS | Windows | Linux |
|---|---|---|---|
| App data deleted / app reinstalled | Recovers | Recovers | Recovers |
| OS reinstalled | Recovers (hardware ID survives) | Support release (new MachineGuid) | Support release (new /etc/machine-id) |
| A different computer | Blocked (correct) | Blocked (correct) | Blocked (correct) |

**Status: included, not turned on.** The Worker's code is in the
`workers/key-delivery/` folder of this repo (see its `README.md`). It's
off by default (`reclaim_url: ""`), and the app works fully without it.
Without it, a lost license file is fixed by you releasing the old activation
in the Polar dashboard.

**Setup (when you want it).** Deploy the key-delivery Worker (its README; email can stay off),
then paste the address its `deploy.sh` prints as *"App reclaim address"*
into `src-tauri/src/license_config.rs`. Use the environment the Worker
talks to:

```rust
    reclaim_url: "https://polar-key-delivery.<your-subdomain>.workers.dev",
```

Leave it `""` to turn reclaim off.

**Testing reclaim on your Mac.** Activate, then quit the app. Delete only
the license file, which mimics wiped app data:

```
rm ~/Library/Application\ Support/com.schwwaaa.junkpile.wgpu.voxel.feedback.volume/license.json
```

Launch, paste the same key, and click Activate. Expected: it activates, with
no limit error. Polar still shows **1** activation on the key: the old one
was released and a new one made. The Terminal shows
`[polar-license] reclaim: {"released":1,"state":"reclaimed"}`.

### What this does NOT do (by your choice)

- **No lockout without the internet.** A revoked key keeps working on a
  machine that never goes online again. Revocation only lands the next time
  the app launches while the machine is online.
- **No mid-session lockout.** Even a confirmed revocation waits for the next
  launch.
- **Still not signed.** `license.json` isn't cryptographically signed, so a
  technical person who studies the app could hand-write one for their own
  computer. The launch re-check catches that whenever the forger's machine
  is online, because Polar has no such activation. Closing it fully needs a
  signed license from a small server of your own.
- Anyone determined can patch the check out of the compiled app. That's
  true of every client-side license system. This one keeps honest people
  honest and makes sharing a key fail once its one activation is used.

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

**Step 1.** Clone or unzip the `floe` repo wherever your projects
live. Then move into its `examples/tauri` folder (replace the path with
yours):

```
cd ~/Projects/floe/examples/tauri
```

**Step 2.** Open `src-tauri/src/license_config.rs` in your editor. In the
`SANDBOX` block, replace `PASTE-SANDBOX-ORGANIZATION-ID` and
`PASTE-SANDBOX-BENEFIT-ID` with the two IDs from Part 2, step 4. Keep the
quotes. Save the file.

**Step 3.** Install the JavaScript tooling:

```
npm install
```

Expected: ends with something like `added 2 packages`.

**Step 4.** Launch it:

```
npm run dev:metal
```

Expected: the first build takes a few minutes because it downloads the
new crates (`reqwest`, `machine-uid`, …). Then **only the controls window**
opens, with the "Activate this machine" popup and the line "Test build —
talking to the Polar sandbox". **No renderer window yet.**

If the popup instead says *"This build has no Polar IDs yet"*, Step 2
wasn't saved.

**Step 5.** Paste your sandbox key → **Activate**.
Expected: "Contacting Polar…", then the popup disappears, the native
renderer window opens, and the License card at the bottom of the controls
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
rm ~/Library/Application\ Support/com.schwwaaa.junkpile.wgpu.voxel.feedback.volume/license.json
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
license key."* The Terminal also prints `[polar-license] launch check: activation no longer valid; gate appears next launch`.
Quit and relaunch once more: now the popup appears. Entering the same key
says *"This license key has been deactivated."* **A revoke is permanent:**
setting the key back to active, or rotating it, doesn't revive it (tested in
production). For a temporary block, use **Disable** instead; re-enabling a
disabled key makes it work again. See `DEVELOPER-GUIDE.md`, caveat C4.

**Step 11. Offline re-check test.** With a valid activation, turn Wi-Fi
off and launch. Expected: renderer opens; the License card says *"License
not checked this time (no connection). Nothing changed."*

**Step 12. Release test.** In the License card, click **Release this
machine** and then click again to confirm. Expected: "Released. Quitting…",
then the app closes. In Polar, the activation count drops to 0. Relaunching
shows the popup again.

**Optional — try every screen without Polar.** Build against the local
stand-in for Polar. Two Terminal windows.

Terminal window 1 (starts the stand-in Polar; leave it running):

```
cd ~/Projects/floe
```

```
python3 tools/mock-polar.py
```

Terminal window 2:

```
cd ~/Projects/floe/examples/tauri
```

```
npm run tauri dev -- --features polar-mock
```

Expected: the app opens with the License required window. Keys that work
with the stand-in: `GOOD-KEY` (full license), `TRIAL-KEY` (14-day trial);
`OTHER-PRODUCT-KEY` is refused as a different product, anything else as not
recognized. Press Ctrl-C in both windows when you're done. The licensing
logic itself is tested in the plugin
(`cd ../../packages/tauri-plugin-polar-license` then `cargo test`).

---

## Part 3b — Test against PRODUCTION Polar (free, no card)

This runs the app in development mode but talks to **real** Polar. Use it
with a free product or a 100% discount code, so nothing is charged.

**Step 1. Browser (polar.sh — production, not sandbox).** Copy two IDs:
- **Organization ID**: Settings → General.
- **Benefit ID**: open the License Keys benefit attached to your product.
  Check that it has **Activation limit: ON, 1** and **Allow customers to
  deactivate: ON**.

**Step 2. Editor.** Open `src-tauri/src/license_config.rs`. In the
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

**Step 5. Terminal**, in the app folder (first run compiles for a few
minutes):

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
(`benefit_id`) and, optionally, your free trial product's
(`trial_benefit_id`). Which one a key belongs to is decided by the benefit ID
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

In `src-tauri/src/license_config.rs`, in the `SANDBOX` block, replace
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

The plugin's automated tests cover all of this against the local mock: `cd ../../packages/tauri-plugin-polar-license` then `cargo test`.

## Part 4 — Going live

1. Recreate the product and the License Keys benefit (activation limit 1)
   in **production** Polar at https://polar.sh.
2. Put the production IDs in the `PRODUCTION` block of `license_config.rs`.
3. Optional: test the real `.app` against the sandbox first:
   `npm run tauri build -- --features polar-sandbox`
4. Final build: `npm run build`. This one talks to production.

## Part 5 — Reusing it in another Tauri app

1. In the new app's `src-tauri` folder: `cargo add tauri-plugin-polar-license`.
2. Copy `license_config.rs` into its `src-tauri/src/`, and the `[features]`
   block from this app's `Cargo.toml`.
3. In `main.rs`, move whatever `setup()` starts at launch into a
   `start_…()` function and register the plugin with it:
   `.plugin(license_config::plugin(start_…))`.
4. Add `"polar-license:default"` to the window's capability (see
   `src-tauri/capabilities/default.json`).
5. Copy the gate markup, CSS, and the "License gate" section of `app.js`, or
   use the plugin's ready-made window instead (see the plugin's README).
6. Create a **new License Keys benefit** for that app in Polar and put its
   benefit ID in that app's `license_config.rs`.

