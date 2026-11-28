// ─────────────────────────────────────────────────────────────────────────
//  POLAR SETTINGS — the only file you edit per app.
//  (Electron version of the Tauri app's src-tauri/src/license_config.rs)
// ─────────────────────────────────────────────────────────────────────────
//
// Polar runs two completely separate worlds:
//
//   * SANDBOX    — fake money, test cards, its own organization + products.
//   * PRODUCTION — real money, a *different* organization ID and benefit ID.
//
// A key bought in the sandbox does not exist in production and vice versa,
// so each world needs its own pair of IDs below.
//
// Which world a build talks to (same table as the Tauri app):
//
//   * `npm run dev:metal`              → dev run        → SANDBOX
//   * `npm run build`                  → packaged app   → PRODUCTION
//   * `npm run build:sandbox`          → packaged app   → SANDBOX
//     (use this to test the real .app / .exe before you go live)
//   * `npm run dev:metal:production`   → dev run        → PRODUCTION
//     (quick test against real Polar without a full build)
//
// How that works in Electron: Tauri used Cargo features and debug/release.
// Electron has no compile step, so:
//   * "dev run" = `app.isPackaged` is false.
//   * dev runs read the POLAR_ENV environment variable (set by
//     dev:metal:production). Packaged apps IGNORE it — otherwise a customer
//     could switch a shipped app to the sandbox and activate it with a key
//     from your public sandbox checkout (test cards are free).
//   * packaged apps read build-flags.json, which `npm run build` /
//     `npm run build:sandbox` write just before packaging. It sits inside
//     app.asar, which the ASAR integrity fuse protects (see README).
//
// Where to find the IDs (in the Polar dashboard of the matching world):
//
//   * ORGANIZATION ID: Settings → General → "Organization ID"
//   * BENEFIT ID:      Benefits → your License Key benefit → the ID in the
//                      page URL / the copy-ID button.
//   * TRIAL BENEFIT ID (optional): Benefits → the License Key benefit on your
//                      free trial product (the one with an expiration, e.g.
//                      14 days) → its ID. Keys from it activate too and show
//                      as "Trial" with the days left. Leave the PASTE-…
//                      placeholder to turn trials off.
//
// Why the benefit ID matters: your organization will sell several apps.
// Every app's keys live under the same organization ID, so without a
// benefit check a key bought for app A would unlock app B. Each app sets
// the benefit ID of *its own* License Key benefit here.

/** Shown to customers in license messages ("Need help? Contact …").
 *  Use an address you actually read. */
const SUPPORT_CONTACT = "you@example.com";

const SANDBOX = {
  name: "sandbox",
  apiBase: "https://sandbox-api.polar.sh",
  organizationId: "PASTE-SANDBOX-ORGANIZATION-ID",
  benefitId: "PASTE-SANDBOX-BENEFIT-ID",
  // The License Key benefit of your free TRIAL product (optional).
  // "PASTE-…" or "" = no trials: trial keys are refused as "a different
  // product".
  trialBenefitId: "PASTE-SANDBOX-TRIAL-BENEFIT-ID",
  // Address of your key-delivery Worker (printed by its deploy.sh as
  // "App reclaim address"), e.g. https://polar-key-delivery.you.workers.dev
  // Lets a computer recover its OWN activation after its license file is
  // lost (app data deleted, reinstall). Leave "" to turn this off.
  reclaimUrl: "",
};

const PRODUCTION = {
  name: "production",
  apiBase: "https://api.polar.sh",
  organizationId: "PASTE-PRODUCTION-ORGANIZATION-ID",
  benefitId: "PASTE-PRODUCTION-BENEFIT-ID",
  trialBenefitId: "PASTE-PRODUCTION-TRIAL-BENEFIT-ID",
  reclaimUrl: "PASTE-YOUR-WORKER-ADDRESS",
};

/** Used only by `npm test`, together with tools/mock-polar.py (repo root). */
const TEST = {
  name: "sandbox",
  apiBase: "http://127.0.0.1:8787",
  organizationId: "00000000-0000-4000-8000-000000000000",
  benefitId: "11111111-1111-4111-8111-111111111111",
  trialBenefitId: "22222222-2222-4222-8222-222222222222",
  reclaimUrl: "http://127.0.0.1:8787",
};

/**
 * Picks the Polar world for this run.
 * @param {{ debug: boolean, envFlag?: string, buildFlag?: string }} run
 *   debug     — true when not packaged (`!app.isPackaged`)
 *   envFlag   — process.env.POLAR_ENV (only honored when debug)
 *   buildFlag — "polar" from build-flags.json (packaged apps)
 */
function active({ debug, envFlag, buildFlag }) {
  const flag = debug ? envFlag : buildFlag;
  if (flag === "production") return PRODUCTION;
  if (debug || flag === "sandbox") return SANDBOX;
  return PRODUCTION;
}

module.exports = { SUPPORT_CONTACT, SANDBOX, PRODUCTION, TEST, active };
