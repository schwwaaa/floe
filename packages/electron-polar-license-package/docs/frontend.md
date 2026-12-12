# The drop-in UI

`ui/polar-license.js` and `ui/polar-license.css` give you three components,
with no framework and no build step. They're the tauri-plugin-polar-license
UI with one change: they talk to `window.polarLicense`. The gate also shows
the voxel app's details block (Status, This computer, Key, Activated,
Server, Last check).

- **The gate:** a full-window overlay, shown until the app is licensed. When a [trial](trials.md) has ended it says **"Your trial has ended"** (and *Status: Trial ended*).
- **The activated popup:** shown once after a key is accepted. A paid key: **"Thank you!"**, *License: Full license*. A trial key: **"Your 14-day trial has started"**, *License: Trial — 14 days left*, and the end date.
- **The panel:** optional version, status, **license type** (*Full license* / *Trial — 9 days left*), trial end date, computer, key, last check, and "Release this machine". On a trial it has a field to **enter the full license key**, which upgrades in place. Open it from your **About** menu item ([trials.md §5](trials.md#5-an-about-menu-item)).

## Use

Working example: [`examples/minimal`](../examples/minimal) (`index.html`, `page.js`).

Copy both files next to your HTML (or point at them from wherever you
serve files), then in a script **file** (a strict CSP blocks inline
scripts):

```js
PolarLicenseUI.mount({
  appName: "Voxel Feedback Volume",
  onLicensed: (status) => {},            // optional, page side (the engine starts in the main process)
  onBuy: () => openStore(),              // optional: shows a "Get a key" button on the gate (e.g. open your checkout page)
  onQuit: () => polarLicense.quit(),     // shows a Quit button on the gate
  onReleased: () => polarLicense.quit(), // after "Release this machine"
  appVersion: "1.2.0",                   // optional: a Version row in the panel
  confirmActivation: true,               // optional: false skips the "Activated" popup
  onUpgraded: (status) => {},            // optional: after a trial → full license upgrade in the panel
});
document.querySelector("#license").addEventListener("click", () => PolarLicenseUI.openPanel());
```

`mount()` reads the status. Licensed → calls `onLicensed`. Not licensed →
shows the gate. After a successful activation the gate closes; by then the
main process has already run its own `onLicensed` (it runs before
`activate()` resolves).

## Behavior

- **Activate** shows "Activating…" and disables the button until Polar
  answers. Errors appear under the field in red, word for word from the
  package.
- **Release** needs two clicks within 4 seconds, so a stray click mid-show
  can't release.
- The panel's "Last check" row keeps polling while the launch check is
  `pending`.
- Escape or a click outside closes the panel. Escape or Enter closes the
  activated popup.
- `PolarLicenseUI.showActivated(status)` shows the popup yourself (e.g. with
  your own gate); `closeActivated()` closes it.

## Styling

Override the variables (all prefixed `--pl-`) on `:root`:

```css
:root { --pl-accent: #ff4d8d; --pl-font: "Inter", sans-serif; }
```

All classes start with `pl-`, so they don't collide with yours. Text is set
with `textContent` only (never `innerHTML`), so nothing from Polar or the
user can inject markup.

## Your own text

```js
PolarLicenseUI.mount({ text: { gateTitle: "Unlock Voxel", activate: "Unlock" } });
```

Keys: `gateEyebrow`, `gateTitle`, `gateBody`, `activate`, `activating`,
`contacting`, `buy`, `quit`, `panelTitle`, `release`, `releaseConfirm`,
`releasing`, `released`, `releaseHelp`, `close`; for trials and the popup:
`trialEndedEyebrow`, `trialEndedTitle`, `trialEndedBody`, `activatedEyebrow`,
`activatedTitle`, `activatedBody`, `trialStartedEyebrow`, `trialStartedTitle`,
`trialStartedBody`, `continue`, `kindPaid`, `kindTrial`, `upgradeBody`,
`upgrade`.

## Your own UI instead

Everything the components do goes through `window.polarLicense`
([api.md](api.md#windowpolarlicense)). The voxel testbed keeps its own
"License required" window and only swaps its calls to `polarLicense.*`.
