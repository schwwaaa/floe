# Minimal example

The smallest Electron app that uses `electron-polar-license-package`: the
[Quick start](../../README.md#quick-start), runnable. One window, the
package, and its drop-in UI. Three files:

| File | What it shows |
|---|---|
| `main.js` | `setupPolarLicense()` with your Polar IDs, and `onLicensed`: where your app's real start goes |
| `index.html` | Loads the drop-in UI (`ui/polar-license.css` and `.js`) |
| `page.js` | `PolarLicenseUI.mount()`: the activation window, plus a **License…** button for the panel |

For a full app (a WebGPU renderer that only starts once licensed, and a
custom activation window instead of the drop-in one), see
[`examples/electron`](../../../../examples/electron) at the repo root.

## Run it without a Polar account

It talks to `tools/mock-polar.py`, a stand-in for Polar on your computer.
Needs Python 3 and Node. Two Terminal windows, from your copy of floe.

Terminal window 1 (leave it running):

```
cd ~/Projects/floe
```

```
python3 tools/mock-polar.py
```

Terminal window 2:

```
cd ~/Projects/floe/packages/electron-polar-license-package
```

```
npm install
```

```
POLAR_API_BASE_OVERRIDE=http://127.0.0.1:8787 npx electron examples/minimal
```

(Windows PowerShell: `$env:POLAR_API_BASE_OVERRIDE="http://127.0.0.1:8787"; npx electron examples/minimal`.
The override only works in dev runs, never in a packaged app.)

Expected: a window titled **Minimal** with the activation window over it.

| Type this key | What happens |
|---|---|
| `GOOD-KEY` | "Thank you!" (full license). The terminal prints `[test-app] onLicensed ****-OD-KEY` |
| `TRIAL-KEY` | Activates as a 14-day trial |
| `OTHER-PRODUCT-KEY` | Refused: "This license key is for a different product…" |
| anything else | Refused: "That license key wasn't recognized…" |

Then:

- **Quit and run it again:** no activation window; `onLicensed` runs at once.
- **License…** opens the panel (type, key, last check). **Release this
  machine**, then click again to confirm: the app closes, and the next run
  asks for a key again.

Press Ctrl-C in window 1 when you're done.

## Use it with real Polar

In `main.js`, put your sandbox IDs in `sandbox(…)` and your production IDs
in `production(…)` ([Polar setup](../../docs/polar-setup.md)), delete the
`reclaimUrl` line (or point it at your Worker), and run
`npx electron examples/minimal` without the override.
