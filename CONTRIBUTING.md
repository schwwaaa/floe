# Contributing

Thanks for helping. Bug reports, docs fixes and PRs are all welcome.

## Layout

| Folder | What | Checks |
|---|---|---|
| `packages/tauri-plugin-polar-license` | Tauri plugin (Rust + TypeScript) | `cargo fmt --all`, `cargo clippy --all-targets -- -D warnings`, `cargo test` |
| `packages/electron-polar-license-package` | Electron npm package | `npm test`, `npm run test:electron` (opens real windows) |
| `packages/tauri-plugin-polar-license/examples/minimal` | Smallest Tauri app using the plugin | `cargo check --features polar-mock` in `src-tauri` (part of `npm run test:tauri-plugin`) |
| `packages/electron-polar-license-package/examples/minimal` | Smallest Electron app using the package | `npm run test:electron` in the package (drives it in real windows) |
| `examples/tauri` | Tauri example | `cargo check` in `src-tauri`, with and without `--features polar-mock`; the licensing tests are the plugin's |
| `examples/electron` | Electron example | `npm test` |
| `workers/reclaim`, `workers/key-delivery` | Cloudflare Workers | `node test/run.mjs` |

From the repo root, `npm test` runs all of them except the real-window
Electron test (`npm run test:electron-package:window`).

## Ground rules

- **Never block a licensed launch.** Anything network-related at launch runs in the background and only acts on a *definitive* Polar answer.
- **Keep the two implementations in step.** A behavior change goes into both `packages/` (and the examples' own UIs when it shows on screen), with tests on both sides.
- **Frozen formats:** `license.json` (`FILE_VERSION`) and the machine fingerprint (`SHA-256("polar-license-v1:" + machine ID)`) must stay identical across Rust and JavaScript. Changing either orphans existing customers' activations; it needs a migration and a major version.
- **Customer messages** are plain, accurate, and only mention things that exist in the app. Polar's raw text goes to the log, never to customers.
- **Behavior claims about Polar** in docs are tagged **[Docs]** (with a link) or **[Tested]** (observed against real Polar). If a test depends on how Polar behaves, model it in the fakes (`tools/mock-polar.py`, `packages/tauri-plugin-polar-license/tests/common/mod.rs`) and say where the behavior comes from.
- **No secrets in the repo.** `config.env`, `secrets.env` and `polar.env` are ignored; real Polar IDs belong in your private testbeds.

## Reporting bugs

Please include: OS, framework (Tauri/Electron) and version, package
version, the `[polar-license]` / `[license]` log lines (remove full keys),
and what the customer saw.
