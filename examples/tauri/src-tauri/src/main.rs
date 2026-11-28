#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod license;
mod license_config;
mod renderer;

use renderer::{RenderCommand, RendererHandle, RendererInfo};
use std::{path::PathBuf, sync::atomic::{AtomicBool, Ordering}};
use tauri::menu::{Menu, MenuBuilder, MenuItem, SubmenuBuilder};
use tauri::Manager;

/// Guards against starting the renderer twice (e.g. a double-clicked
/// Activate button).
struct RendererStarted(AtomicBool);

/// Result of this launch's background check with Polar, for the License card.
struct LastRecheck(std::sync::Mutex<Option<String>>);

#[tauri::command]
fn get_renderer_info(state: tauri::State<'_, RendererHandle>) -> RendererInfo { state.info() }

#[tauri::command]
fn set_param(state: tauri::State<'_, RendererHandle>, name: String, value: f32) -> Result<(), String> {
    if !matches!(name.as_str(),
        "render_scale" | "retention" | "diffusion" | "erosion" | "injection" |
        "advection" | "swirl" | "simulation_speed" | "density" | "ray_steps" |
        "exposure" | "bloom" | "fog" | "threshold" | "hue_shift" |
        "camera_yaw" | "camera_pitch" | "camera_distance" | "camera_fov" |
        "auto_orbit" | "slice_depth" | "slice_thickness") {
        return Err(format!("unknown parameter: {name}"));
    }
    if !value.is_finite() { return Err("parameter must be finite".into()); }
    state.send(RenderCommand::SetParam(name, value));
    Ok(())
}

#[tauri::command]
fn set_volume_size(state: tauri::State<'_, RendererHandle>, size: u32) -> Result<(), String> {
    if !matches!(size, 64 | 96 | 128 | 160 | 192 | 256) { return Err("volume size must be 64, 96, 128, 160, 192, or 256".into()); }
    state.send(RenderCommand::SetVolumeSize(size)); Ok(())
}

#[tauri::command]
fn set_resolution_preset(state: tauri::State<'_, RendererHandle>, preset: String) -> Result<(), String> {
    if !matches!(preset.as_str(), "window" | "1080p" | "4k" | "8k") { return Err(format!("unknown resolution preset: {preset}")); }
    state.send(RenderCommand::SetResolutionPreset(preset)); Ok(())
}

#[tauri::command]
fn set_scene(state: tauri::State<'_, RendererHandle>, scene: u32) -> Result<(), String> {
    if scene > 3 { return Err("scene must be between 0 and 3".into()); }
    state.send(RenderCommand::SetScene(scene)); Ok(())
}

#[tauri::command]
fn set_view_mode(state: tauri::State<'_, RendererHandle>, mode: u32) -> Result<(), String> {
    if mode > 4 { return Err("view mode must be between 0 and 4".into()); }
    state.send(RenderCommand::SetViewMode(mode)); Ok(())
}

#[tauri::command]
fn set_paused(state: tauri::State<'_, RendererHandle>, paused: bool) { state.send(RenderCommand::SetPaused(paused)); }
#[tauri::command]
fn clear_volume(state: tauri::State<'_, RendererHandle>) { state.send(RenderCommand::ClearVolume); }
#[tauri::command]
fn reset_params(state: tauri::State<'_, RendererHandle>) { state.send(RenderCommand::ResetParams); }
#[tauri::command]
fn trigger_burst(state: tauri::State<'_, RendererHandle>) { state.send(RenderCommand::TriggerBurst); }

#[tauri::command]
fn toggle_renderer_fullscreen(app: tauri::AppHandle) -> Result<bool, String> {
    let window = app.get_window("renderer").ok_or_else(|| "renderer window not found".to_string())?;
    let next = !window.is_fullscreen().map_err(|error| error.to_string())?;
    window.set_fullscreen(next).map_err(|error| error.to_string())?;
    Ok(next)
}

// ── License gate ────────────────────────────────────────────────────────

fn license_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| format!("Couldn't find the app data folder: {e}"))
}

/// Creates the native renderer window and starts wgpu. This used to run
/// unconditionally inside setup(); now it only runs once a license is good.
/// MUST run on the main thread: macOS only allows windows and Metal
/// surfaces to be created there.
fn start_renderer(app: &tauri::AppHandle) -> Result<(), String> {
    if app.state::<RendererStarted>().0.swap(true, Ordering::SeqCst) { return Ok(()); }
    let renderer_window = tauri::window::WindowBuilder::new(app, "renderer")
        .title("Junkpile wgpu Voxel Feedback Volume \u{b7} Native Surface")
        .inner_size(1280.0, 720.0).min_inner_size(480.0, 270.0).resizable(true).build()
        .map_err(|e| e.to_string())?;
    let handle = renderer::start(renderer_window.clone())?;
    let resize_handle = handle.clone();
    renderer_window.on_window_event(move |event| match event {
        tauri::WindowEvent::Resized(size) => resize_handle.send(RenderCommand::Resize(size.width, size.height)),
        tauri::WindowEvent::ScaleFactorChanged { new_inner_size, .. } => resize_handle.send(RenderCommand::Resize(new_inner_size.width, new_inner_size.height)),
        tauri::WindowEvent::Destroyed => resize_handle.send(RenderCommand::Shutdown),
        _ => {}
    });
    app.manage(handle);
    Ok(())
}

/// Async commands run on a background thread, so hop to the main thread to
/// build the window, and wait for the result.
async fn start_renderer_on_main_thread(app: &tauri::AppHandle) -> Result<(), String> {
    let (tx, rx) = std::sync::mpsc::channel();
    let main_app = app.clone();
    app.run_on_main_thread(move || { let _ = tx.send(start_renderer(&main_app)); })
        .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || rx.recv())
        .await
        .map_err(|e| e.to_string())?
        .map_err(|_| "renderer start was interrupted".to_string())?
}

#[tauri::command]
fn license_status(app: tauri::AppHandle) -> Result<license::LicenseStatus, String> {
    Ok(license::status(&license_dir(&app)?))
}

/// None while the background check is still running.
#[tauri::command]
fn license_recheck_result(state: tauri::State<'_, LastRecheck>) -> Option<String> {
    state.0.lock().ok().and_then(|g| g.clone())
}

#[tauri::command]
async fn activate_license(app: tauri::AppHandle, key: String) -> Result<license::LicenseStatus, String> {
    let status = license::activate(&license_dir(&app)?, &key).await?;
    start_renderer_on_main_thread(&app).await?;
    Ok(status)
}

#[tauri::command]
async fn release_license(app: tauri::AppHandle) -> Result<(), String> {
    license::deactivate(&license_dir(&app)?).await
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle) { app.exit(0); }

// ── About menu ──────────────────────────────────────────────────────────
//
// A top-level "About <app>…" item: in the app menu on macOS (where About
// always lives), in a Help menu on Windows and Linux. Clicking it brings the
// controls window forward and opens its About window (src/app.js →
// window.showAbout), which shows the version and the license: Full license
// or Trial (with days left), key, computer, activation date, last check.

const ABOUT_MENU_ID: &str = "about";

#[derive(serde::Serialize)]
struct AppInfo { name: String, version: String }

/// Name and version for the About window (from tauri.conf.json).
#[tauri::command]
fn app_info(app: tauri::AppHandle) -> AppInfo {
    let info = app.package_info();
    AppInfo { name: info.name.clone(), version: info.version.to_string() }
}

fn build_menu<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> tauri::Result<Menu<R>> {
    let name = app.package_info().name.clone();
    let about = MenuItem::with_id(app, ABOUT_MENU_ID, format!("About {name}\u{2026}"), true, None::<&str>)?;
    #[cfg(target_os = "macos")]
    {
        // Replacing the default macOS menu: keep Edit, so copy/paste keep
        // working in the license key field, and the usual app/Window items.
        let app_menu = SubmenuBuilder::new(app, &name)
            .item(&about).separator().services().separator()
            .hide().hide_others().show_all().separator().quit().build()?;
        let edit = SubmenuBuilder::new(app, "Edit")
            .undo().redo().separator().cut().copy().paste().select_all().build()?;
        let window = SubmenuBuilder::new(app, "Window")
            .minimize().maximize().separator().close_window().build()?;
        MenuBuilder::new(app).item(&app_menu).item(&edit).item(&window).build()
    }
    #[cfg(not(target_os = "macos"))]
    {
        let help = SubmenuBuilder::new(app, "Help").item(&about).build()?;
        MenuBuilder::new(app).item(&help).build()
    }
}

/// Menu click → show the About window in the controls page.
fn on_menu_event<R: tauri::Runtime>(app: &tauri::AppHandle<R>, event: tauri::menu::MenuEvent) {
    if event.id() != ABOUT_MENU_ID { return; }
    if let Some(controls) = app.get_webview_window("controls") {
        let _ = controls.unminimize();
        let _ = controls.show();
        let _ = controls.set_focus();
        let _ = controls.eval("window.showAbout && window.showAbout()");
    }
}

fn main() {
    let builder = tauri::Builder::default();
    // macOS: one menu bar for the whole app. Windows/Linux: menus belong to a
    // window, so it's set on the controls window only (see setup) — the
    // renderer window keeps its full surface.
    #[cfg(target_os = "macos")]
    let builder = builder.menu(|app| build_menu(app));
    builder
        .on_menu_event(on_menu_event)
        .manage(RendererStarted(AtomicBool::new(false)))
        .manage(LastRecheck(std::sync::Mutex::new(None)))
        .setup(|app| {
            // Licensed on a previous launch? Start immediately — no network call.
            let dir = license_dir(app.handle()).map_err(std::io::Error::other)?;
            if license::status(&dir).licensed {
                start_renderer(app.handle()).map_err(std::io::Error::other)?;
                // Re-check with Polar in the background. The renderer is
                // already running and nothing here waits on the result.
                let app_handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let outcome = license::recheck(&dir).await;
                    eprintln!("[license] launch re-check: {outcome:?}");
                    if let Ok(mut slot) = app_handle.state::<LastRecheck>().0.lock() {
                        *slot = Some(outcome.describe());
                    }
                });
            }
            if let Some(controls) = app.get_webview_window("controls") {
                #[cfg(not(target_os = "macos"))]
                controls.set_menu(build_menu(app.handle())?)?;
                let app_handle = app.handle().clone();
                controls.on_window_event(move |event| { if matches!(event, tauri::WindowEvent::CloseRequested { .. }) { app_handle.exit(0); } });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![get_renderer_info, set_param, set_volume_size, set_resolution_preset, set_scene, set_view_mode, set_paused, clear_volume, reset_params, trigger_burst, toggle_renderer_fullscreen, license_status, license_recheck_result, activate_license, release_license, quit_app, app_info])
        .run(tauri::generate_context!())
        .expect("error running wgpu voxel feedback volume");
}
