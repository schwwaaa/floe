# How the Tauri app became this Electron app

This explains the conversion so you can do the same with your other Tauri +
wgpu apps. The short version: **everything is now Electron.** The controls
page is unchanged, the license code is the `electron-polar-license-package` package
(`license.rs`'s behavior, as a reusable Electron package), and
the renderer is `renderer.rs` ported to JavaScript, drawing with **WebGPU**,
which is built into Electron. Your three `.wgsl` shaders are used as they
are. No Rust, no `cargo`.

## 1. Why the shaders carry over unchanged

wgpu (Rust) is an implementation of **WebGPU**, the same GPU API Chromium
puts in every page as `navigator.gpu`. Same concepts (adapter, device,
textures, bind groups, pipelines, passes), same shader language (WGSL).
So porting the renderer is renaming, not redesigning:

| wgpu (Rust) | WebGPU (JavaScript) |
|---|---|
| `instance.request_adapter`, `adapter.request_device` | `navigator.gpu.requestAdapter()`, `adapter.requestDevice()` |
| `surface.configure(&device, &config)` | `canvas.getContext("webgpu").configure({ device, format })` |
| `device.create_texture(&TextureDescriptor { … })` | `device.createTexture({ … })` |
| `#[repr(C)] struct Uniforms` + `bytemuck` | one 144-byte `ArrayBuffer` with `Float32Array` / `Uint32Array` views |
| `queue.write_buffer(…)` | `device.queue.writeBuffer(…)` |
| `include_str!("volume.wgsl")` | main.js reads the `.wgsl` files and hands the text to the page |
| a render thread, `thread::sleep(16 ms)` | `requestAnimationFrame` (the display's refresh) |
| `PresentMode::Fifo` (waits for the GPU) | at most 2 frames queued (`onSubmittedWorkDone`) |
| `mpsc` channel of `RenderCommand`s | IPC messages from main.js |
| `Arc<RwLock<RendererInfo>>` | the page sends `RendererInfo` to main.js every 500 ms |

## 2. The shape

```
Tauri app (one Rust program)               Electron app (one Electron program)
├── "controls" webview window              ├── controls window   src/index.html, app.js (one line changed)
├── "renderer" native window + wgpu        ├── renderer window   src/renderer/ (renderer.js + your .wgsl)
├── #[tauri::command] fns                  ├── main.js           the same command names
└── license.rs                             └── electron-polar-license-package (package) license.rs's behavior
```

Main process (Node.js) ↔ windows: Electron's IPC. Each window has a
**preload** script, the only bridge, because the pages run sandboxed:

- `preload.js` gives the controls page `window.native.invoke(command, args)`:
  Tauri's `invoke`, same behavior.
- `renderer-preload.js` gives the renderer page `window.rendererHost`:
  receive commands, send info, get the shader text.

## 3. File by file

| Tauri | Electron | What changed |
|---|---|---|
| `src-tauri/src/renderer.rs` | `src/renderer/renderer.js` | Ported, same numbers and order. Uniform defaults, parameter clamps, scene and view names, output presets, ping-pong volumes and the three passes are all identical. |
| `src-tauri/src/*.wgsl` | `src/renderer/shaders/*.wgsl` | **Nothing.** Same files. |
| `main.rs` `start_renderer()` | `electron/renderer-window.js` | Opens the renderer `BrowserWindow`, waits for "ready". Fullscreen = `setFullScreen`. |
| `main.rs` `#[tauri::command]` checks | `electron/render-commands.js` | Same rules, same error text (tested). |
| `main.rs` `setup()` | `electron/main.js` | Licensed → open the renderer, then check in the background. |
| `license.rs` | the `electron-polar-license-package` package | Same behavior, as a package; wired up in `main.js` with `setupPolarLicense()`. |
| `license_config.rs` | `electron/license-config.js` | Same settings. |
| `tauri.conf.json` windows + CSP | `main.js` `BrowserWindow`s + `<meta>` CSP | Same sizes and titles. |
| `withGlobalTauri` | `electron/preload.js` | `window.native.invoke` |
| `src/app.js` | `src/app.js` | `window.__TAURI__.core.invoke` → `window.native.invoke`; one message names the new settings file. |

### Details that matter in the real world

- **Color.** `present.wgsl` applies gamma itself (`pow(color, 1/2.2)`), so
  the output must be a non-sRGB format. wgpu picked `Bgra8Unorm` on Metal;
  WebGPU's preferred canvas format on a Mac is `bgra8unorm`. Same image.
- **Frame pacing.** wgpu's `Fifo` made the Rust loop wait for the GPU. A
  browser page doesn't wait on its own: if the GPU is slower than the display
  (8K output, a 256³ volume), frames would pile up, and latency, memory and
  control lag would keep growing. `renderer.js` keeps at most 2 frames
  queued. This was found in testing: without it, a slow GPU never caught up.
- **Background windows.** The renderer window has
  `backgroundThrottling: false`, so it keeps full rate when it isn't
  focused, which is the normal case for an output on a projector.
- **Linux.** Chromium enables WebGPU by default on macOS and Windows, not
  on Linux. `main.js` adds two switches on Linux only
  (`enable-unsafe-webgpu`, `enable-features=Vulkan`). Without them there's
  no GPU adapter on Linux (tested). The controls show the adapter name; if
  it says `swiftshader`, Chromium fell back to the CPU (slow), and that
  Linux GPU or driver isn't supported by Chromium.
- **Licensing gate.** The renderer window is only ever created by
  `main.js`, after the license check passed: the same gate as Tauri's
  `start_renderer()`.

## 4. Running and building

| Tauri | Electron |
|---|---|
| `npm run dev:metal` (`tauri dev`) | `npm run dev:metal` or `npm run dev` (same thing: Electron picks Metal on a Mac) |
| `npm run dev:metal:production` | `npm run dev:metal:production` or `npm run dev:production` |
| `npm run build` (`tauri build`) | `npm run build` (electron-builder) |
| `--features polar-sandbox` | `npm run build:sandbox` |

The first `npm run dev` starts in seconds: there is no compile step.

## 5. Doing this to your next app

1. Copy `electron/`, `scripts/` and `src/renderer/index.html`.
2. Port that app's `renderer.rs` to `src/renderer/renderer.js` with the
   table in section 1; copy its `.wgsl` files to `src/renderer/shaders/`
   unchanged (rename the list in `renderer-window.js` if the names differ).
3. Put that app's command checks from its `main.rs` into
   `render-commands.js`, and the same names into `COMMANDS` in `main.js`.
4. In its `src/app.js`, change the `invoke` line.
5. Set the window titles and sizes, `APP_ID` (in `main.js` and
   `package.json`), and the Polar IDs in `license-config.js`.
6. `npm test`, then `npm run dev`.
