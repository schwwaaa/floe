// The smallest Tauri app that uses tauri-plugin-polar-license: the README's
// Quick start, runnable. One window, the plugin, and its drop-in UI.
//
// What happens:
//   1. The window opens and the drop-in UI asks for a license key
//      (or nothing is asked, if this computer is already activated).
//   2. Once the license is good, the plugin calls `start_app` (below).
//      In a real app that's where your main window, renderer or audio
//      engine starts. Here it only changes the window title.

// Hides the extra console window on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::Manager;

fn main() {
    let licensing = tauri_plugin_polar_license::Builder::new()
        // Your IDs from Polar (docs/polar-setup.md). Production for shipped
        // builds, sandbox for testing; the two share nothing.
        .production("PASTE-PRODUCTION-ORG-ID", "PASTE-PRODUCTION-BENEFIT-ID")
        .sandbox("PASTE-SANDBOX-ORG-ID", "PASTE-SANDBOX-BENEFIT-ID")
        // Debug builds (`cargo run`) use the sandbox, release builds production.
        .use_sandbox(cfg!(debug_assertions))
        // Added to every error message: "Need help? Contact …".
        .support_contact("support@example.com")
        // Runs once the license is good: at launch if this computer is already
        // activated, or right after a successful activation. On the main thread.
        .on_licensed(start_app);

    // `cargo run --features polar-mock`: talk to the local stand-in for Polar
    // (tools/mock-polar.py) instead, so you can try it without a Polar account.
    // These IDs are the ones the stand-in expects.
    #[cfg(feature = "polar-mock")]
    let licensing = licensing.environment(
        tauri_plugin_polar_license::Environment::custom(
            "sandbox",
            "http://127.0.0.1:8787",
            "00000000-0000-4000-8000-000000000000",
            "11111111-1111-4111-8111-111111111111",
        )
        .with_trial("22222222-2222-4222-8222-222222222222"),
    );

    tauri::Builder::default()
        .plugin(licensing.build())
        .run(tauri::generate_context!())
        .expect("error while running the app");
}

/// Your app's real start. Must return Ok(()) when it started, or
/// Err(message): the customer then sees "Activated, but the app couldn't
/// start: <message>".
fn start_app(app: &tauri::AppHandle) -> Result<(), String> {
    eprintln!("[minimal] licensed: starting the app");
    let window = app.get_webview_window("main").ok_or("the main window is missing")?;
    window.set_title("Minimal — licensed").map_err(|e| e.to_string())
}
