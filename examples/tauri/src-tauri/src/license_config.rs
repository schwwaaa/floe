//! ─────────────────────────────────────────────────────────────────────────
//!  POLAR SETTINGS — the only file you edit per app.
//!  (The licensing itself is floe's Tauri plugin, tauri-plugin-polar-license.)
//! ─────────────────────────────────────────────────────────────────────────
//!
//! Polar runs two completely separate worlds:
//!
//!   * SANDBOX    — fake money, test cards, its own organization + products.
//!   * PRODUCTION — real money, a *different* organization ID and benefit ID.
//!
//! A key bought in the sandbox does not exist in production and vice versa,
//! so each world needs its own pair of IDs below.
//!
//! Which world a build talks to:
//!
//!   * `npm run dev:metal` / `tauri dev`         → debug build   → SANDBOX
//!   * `npm run build` (`tauri build`)           → release build → PRODUCTION
//!   * `npm run tauri build -- --features polar-sandbox`
//!                                               → release build → SANDBOX
//!     (use this to test the real .app bundle before you go live)
//!   * `npm run dev:metal:production`            → debug build   → PRODUCTION
//!     (quick test against real Polar without a full release build)
//!
//! Where to find the IDs (in the Polar dashboard of the matching world):
//!
//!   * ORGANIZATION ID: Settings → General → "Organization ID"
//!   * BENEFIT ID:      Benefits → your License Key benefit → the ID in the
//!                      page URL / the copy-ID button.
//!   * TRIAL BENEFIT ID (optional): Benefits → the License Key benefit on your
//!                      free trial product (the one with an expiration, e.g.
//!                      14 days) → its ID. Keys from it activate too and show
//!                      as "Trial" with the days left. Leave the PASTE-…
//!                      placeholder to turn trials off.
//!
//! Why the benefit ID matters: your organization will sell several apps.
//! Every app's keys live under the same organization ID, so without a
//! benefit check a key bought for app A would unlock app B. Each app sets
//! the benefit ID of *its own* License Key benefit here.

/// Shown to customers in license messages ("Need help? Contact …").
/// Use an address you actually read.
pub const SUPPORT_CONTACT: &str = "schwwaaa@gmail.com";

pub struct PolarEnvironment {
    pub name: &'static str,
    pub api_base: &'static str,
    pub organization_id: &'static str,
    pub benefit_id: &'static str,
    /// The License Key benefit of your free TRIAL product (optional).
    /// "PASTE-…" or "" = no trials: trial keys are refused as "a different
    /// product".
    pub trial_benefit_id: &'static str,
    /// Address of your key-delivery Worker (printed by its deploy.sh as
    /// "App reclaim address"), e.g. https://polar-key-delivery.you.workers.dev
    /// Lets a computer recover its OWN activation after its license file is
    /// lost (app data deleted, reinstall). Leave "" to turn this off.
    pub reclaim_url: &'static str,
}

#[cfg_attr(feature = "polar-mock", allow(dead_code))]
pub const SANDBOX: PolarEnvironment = PolarEnvironment {
    name: "sandbox",
    api_base: "https://sandbox-api.polar.sh",
    organization_id: "PASTE-SANDBOX-ORGANIZATION-ID",
    benefit_id: "PASTE-SANDBOX-BENEFIT-ID",
    trial_benefit_id: "PASTE-SANDBOX-TRIAL-BENEFIT-ID",
    reclaim_url: "",
};

#[cfg_attr(feature = "polar-mock", allow(dead_code))]
pub const PRODUCTION: PolarEnvironment = PolarEnvironment {
    name: "production",
    api_base: "https://api.polar.sh",
    organization_id: "PASTE-PRODUCTION-ORGANIZATION-ID",
    benefit_id: "PASTE-PRODUCTION-BENEFIT-ID",
    trial_benefit_id: "PASTE-PRODUCTION-TRIAL-BENEFIT-ID",
    reclaim_url: "https://polar-key-delivery.schwwaaa.workers.dev",
};

/// Used only with `--features polar-mock`, together with
/// tools/mock-polar.py (repo root): a fake Polar on this computer, for
/// trying every license screen without a Polar account.
/// Test keys: GOOD-KEY, TRIAL-KEY, OTHER-PRODUCT-KEY (see mock-polar.py).
#[cfg(feature = "polar-mock")]
pub const MOCK: PolarEnvironment = PolarEnvironment {
    name: "sandbox",
    api_base: "http://127.0.0.1:8787",
    organization_id: "00000000-0000-4000-8000-000000000000",
    benefit_id: "11111111-1111-4111-8111-111111111111",
    trial_benefit_id: "22222222-2222-4222-8222-222222222222",
    reclaim_url: "http://127.0.0.1:8787",
};

/// The world this build talks to (see the table at the top of this file).
pub fn active() -> &'static PolarEnvironment {
    #[cfg(feature = "polar-mock")]
    return &MOCK;
    #[cfg(not(feature = "polar-mock"))]
    if cfg!(feature = "polar-production") {
        &PRODUCTION
    } else if cfg!(debug_assertions) || cfg!(feature = "polar-sandbox") {
        &SANDBOX
    } else {
        &PRODUCTION
    }
}

/// Hands the settings above to floe's licensing plugin
/// (packages/tauri-plugin-polar-license). `on_licensed` runs once the
/// license is good: at startup if this computer is already activated, or
/// right after a successful activation. You don't need to change this.
pub fn plugin<R, F>(on_licensed: F) -> tauri::plugin::TauriPlugin<R>
where
    R: tauri::Runtime,
    F: Fn(&tauri::AppHandle<R>) -> Result<(), String> + Send + Sync + 'static,
{
    use tauri_plugin_polar_license::{Builder, Environment};
    let env = active();
    let environment = Environment::custom(env.name, env.api_base, env.organization_id, env.benefit_id)
        .with_trial(env.trial_benefit_id);
    let mut builder = Builder::new()
        .environment(environment)
        .support_contact(SUPPORT_CONTACT)
        .on_licensed(on_licensed);
    if !env.reclaim_url.is_empty() {
        builder = builder.reclaim_url(env.reclaim_url);
    }
    builder.build()
}
