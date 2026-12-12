# Minimal example

The smallest Tauri app that uses `tauri-plugin-polar-license`: the
[Quick start](../../README.md#quick-start), runnable. One window, the plugin,
and its drop-in UI. The files that matter:

| File | What it shows |
|---|---|
| `src-tauri/src/main.rs` | The plugin's `Builder` with your Polar IDs, and `on_licensed`: where your app's real start goes |
| `src-tauri/capabilities/default.json` | `polar-license:default`: lets the window call the plugin |
| `src-tauri/tauri.conf.json` | `withGlobalTauri: true`, which the drop-in UI needs |
| `src/index.html` | Loads the drop-in UI (`polar-license.css` and `.js`) |
| `src/page.js` | `PolarLicenseUI.mount()`: the activation window, plus a **License…** button for the panel |
| `src-tauri/build.rs` | Copies the drop-in UI from the plugin's `ui/` folder into `src/` (in your app, copy the two files once by hand) |

For a full app (a wgpu renderer window that only starts once licensed, and a
custom activation window instead of the drop-in one), see
[`examples/tauri`](../../../../examples/tauri) at the repo root.

## Run it without a Polar account

It talks to `tools/mock-polar.py`, a stand-in for Polar on your computer.
Needs Python 3 and Rust (no Node). Two Terminal windows, from your copy of
floe.

Terminal window 1 (leave it running):

```
cd ~/Projects/floe
```

```
python3 tools/mock-polar.py
```

Terminal window 2:

```
cd ~/Projects/floe/packages/tauri-plugin-polar-license/examples/minimal/src-tauri
```

```
cargo run --features polar-mock
```

The first build takes a few minutes. Expected: a window titled
**Minimal — not licensed** with the activation window over it.

| Type this key | What happens |
|---|---|
| `GOOD-KEY` | "Thank you!" (full license). The title changes to **Minimal — licensed**; the terminal prints `[minimal] licensed: starting the app` |
| `TRIAL-KEY` | Activates as a 14-day trial |
| `OTHER-PRODUCT-KEY` | Refused: "This license key is for a different product…" |
| anything else | Refused: "That license key wasn't recognized…" |

Then:

- **Close the window and run `cargo run --features polar-mock` again:** no
  activation window; the title says licensed at once.
- **License…** opens the panel (type, key, last check). **Release this
  machine**, then click again to confirm: the app closes, and the next run
  asks for a key again.

Press Ctrl-C in window 1 when you're done.

## Use it with real Polar

In `src-tauri/src/main.rs`, replace the `PASTE-…` values with your IDs
([Polar setup](../../docs/polar-setup.md)) and run `cargo run` without the
feature: debug builds use your sandbox IDs, release builds production.
