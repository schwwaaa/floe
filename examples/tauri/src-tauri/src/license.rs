//! Polar license gate — activate once, then never block again.
//!
//! Lifecycle (see LICENSING.md for the full walkthrough):
//!
//!   1. First launch: no license file → the popup asks for a key.
//!   2. `activate()` calls Polar ONCE. Polar uses up the key's single
//!      activation slot and returns an activation ID.
//!   3. We write `license.json` into the app's data folder. From then on
//!      every launch reads that file and starts the renderer immediately,
//!      without waiting on the network — offline gigs are never affected.
//!   4. At each launch, `recheck()` runs in the BACKGROUND, after the
//!      renderer has already started. Only an explicit "this key/activation
//!      is gone" from Polar (404 ResourceNotFound: revoked, disabled,
//!      expired, or released) deletes license.json, which takes effect at the
//!      NEXT launch. Offline, timeouts, Polar outages, anything unexpected →
//!      nothing changes. The running session is never interrupted.
//!   5. `deactivate()` ("Release this machine") gives the slot back to Polar
//!      so the key can be used on a new computer.
//!
//! The file is bound to this computer: it stores a hash of the OS machine
//! ID, and a copied file on another computer doesn't match, so that computer
//! shows the popup.
//!
//! Paid and trial keys: a key belongs to one Polar benefit. Keys from the
//! paid benefit are "paid"; keys from the optional trial benefit
//! (license_config.rs → trial_benefit_id) are "trial". The kind comes from
//! the benefit ID Polar reports, never from the key's text. A trial key
//! carries Polar's expires_at, saved in license.json; the trial ends at the
//! first launch on or after that date, even offline, and never in the middle
//! of a session. While on a trial, entering a paid key upgrades in place.

use crate::license_config::{self, PolarEnvironment};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{fs, path::{Path, PathBuf}, sync::OnceLock, time::{Duration, SystemTime, UNIX_EPOCH}};

const FILE_NAME: &str = "license.json";
const FILE_VERSION: u32 = 1;
const NETWORK_TIMEOUT: Duration = Duration::from_secs(15);

// ── What we save on disk ────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredLicense {
    version: u32,
    environment: String,
    organization_id: String,
    benefit_id: String,
    key: String,
    display_key: String,
    activation_id: String,
    label: String,
    machine: String,
    activated_at: String,
    /// Set when Polar says the key/activation is no longer valid. The record
    /// is KEPT (not deleted) so that if the key is reinstated, this same
    /// computer reuses its existing activation instead of hitting the
    /// one-computer limit with its own old activation.
    #[serde(default)]
    revoked: bool,
    /// Polar's expiry date for this key (trial keys), if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    expires_at: Option<String>,
}

// ── What we tell the HTML side ──────────────────────────────────────────

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LicenseStatus {
    pub licensed: bool,
    /// false when license_config.rs still has PASTE-… placeholders.
    pub configured: bool,
    pub environment: String,
    pub label: Option<String>,
    pub display_key: Option<String>,
    pub activated_at: Option<String>,
    /// "paid" or "trial" while licensed (from the key's benefit), else None.
    pub kind: Option<String>,
    /// When the key expires (ISO 8601); trial keys have one.
    pub expires_at: Option<String>,
    /// Trial only: whole days left, rounded up; 0 once the end has passed.
    pub trial_days_left: Option<u32>,
    /// This computer's trial had ended when the app started (licensed is
    /// false, and the "License required" window says the trial has ended).
    pub trial_ended: bool,
    // ── For the "License required" window ──
    /// This computer's name (the label Polar records with an activation).
    pub this_computer: String,
    /// true when this computer was activated but Polar has since reported
    /// the key or activation gone (revoked, disabled, expired or released).
    /// An ended trial is reported as trial_ended instead.
    pub deactivated: bool,
    /// The key and date of that deactivated activation or ended trial.
    pub previous_key: Option<String>,
    pub previous_activated_at: Option<String>,
}

// ── What Polar sends back (only the fields we use) ─────────────────────

#[derive(Debug, Deserialize)]
struct ActivationResponse {
    id: String,
    label: String,
    created_at: String,
    license_key: GrantedKey,
}

#[derive(Debug, Deserialize)]
struct GrantedKey {
    benefit_id: String,
    display_key: String,
    /// Set when the benefit has an expiration (e.g. a 14-day trial).
    #[serde(default)]
    expires_at: Option<String>,
}

#[derive(Debug, Deserialize)]
struct PolarError {
    #[serde(default)]
    error: String,
    #[serde(default)]
    detail: serde_json::Value,
}

// ── Environment helpers ─────────────────────────────────────────────────

fn env() -> &'static PolarEnvironment { license_config::active() }

fn is_configured(e: &PolarEnvironment) -> bool {
    !e.organization_id.starts_with("PASTE-") && !e.benefit_id.starts_with("PASTE-")
}

/// The trial benefit ID, if one is set (not "" or a PASTE- placeholder).
fn trial_benefit(e: &PolarEnvironment) -> Option<&'static str> {
    let id = e.trial_benefit_id.trim();
    (!id.is_empty() && !id.starts_with("PASTE")).then_some(id)
}

/// "paid" / "trial" for this app's two benefits; None = another product.
fn kind_of(benefit_id: &str) -> Option<&'static str> {
    let e = env();
    if benefit_id == e.benefit_id {
        Some("paid")
    } else if trial_benefit(e) == Some(benefit_id) {
        Some("trial")
    } else {
        None
    }
}

// ── Dates (no extra crate: Polar's expires_at is ISO 8601 / RFC 3339) ──

fn unix_now() -> i64 {
    #[cfg(test)]
    if let Some(t) = std::env::var("LICENSE_TEST_CLOCK").ok().and_then(|v| v.parse().ok()) {
        return t;
    }
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// When this app launched (the first license call). A trial ends at the first
/// launch on or after its expiry date, never in the middle of a session.
fn launched_at() -> i64 {
    // Tests move the clock between "launches".
    #[cfg(test)]
    if std::env::var("LICENSE_TEST_CLOCK").is_ok() {
        return unix_now();
    }
    static LAUNCHED: OnceLock<i64> = OnceLock::new();
    *LAUNCHED.get_or_init(unix_now)
}

/// Days since 1970-01-01 (Howard Hinnant's days_from_civil).
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let doy = (153 * ((m + 9) % 12) + 2) / 5 + d - 1;
    era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468
}

/// `YYYY-MM-DD[T ]HH:MM:SS[.fraction][Z|±HH:MM]` → Unix seconds.
fn parse_rfc3339(text: &str) -> Option<i64> {
    let s = text.trim();
    if s.len() < 19 || !s.is_char_boundary(19) || !matches!(s.as_bytes()[10], b'T' | b't' | b' ') {
        return None;
    }
    let n = |r: std::ops::Range<usize>| -> Option<i64> {
        let part = s.get(r)?;
        part.bytes().all(|b| b.is_ascii_digit()).then(|| part.parse().ok()).flatten()
    };
    if &s[4..5] != "-" || &s[7..8] != "-" || &s[13..14] != ":" || &s[16..17] != ":" {
        return None;
    }
    let (y, mo, d, h, mi, sec) = (n(0..4)?, n(5..7)?, n(8..10)?, n(11..13)?, n(14..16)?, n(17..19)?);
    if !(1..=12).contains(&mo) || !(1..=31).contains(&d) || h > 23 || mi > 59 || sec > 60 {
        return None;
    }
    let mut tail = &s[19..];
    if let Some(frac) = tail.strip_prefix('.') {
        let digits = frac.bytes().take_while(u8::is_ascii_digit).count();
        if digits == 0 { return None; }
        tail = &frac[digits..];
    }
    let offset = match tail {
        "" | "Z" | "z" => 0,
        _ => {
            let sign = match tail.as_bytes()[0] { b'+' => 1, b'-' => -1, _ => return None };
            let hm = tail[1..].replace(':', "");
            if hm.len() != 4 || !hm.bytes().all(|b| b.is_ascii_digit()) { return None; }
            sign * (hm[..2].parse::<i64>().ok()? * 3600 + hm[2..].parse::<i64>().ok()? * 60)
        }
    };
    Some(days_from_civil(y, mo, d) * 86_400 + h * 3600 + mi * 60 + sec - offset)
}

/// Unix seconds → `YYYY-MM-DDTHH:MM:SSZ` (Howard Hinnant's civil_from_days).
fn format_rfc3339(unix: i64) -> String {
    let (days, secs) = (unix.div_euclid(86_400), unix.rem_euclid(86_400));
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", secs / 3600, secs % 3600 / 60, secs % 60)
}

/// Whole days left, rounded up ("14 days left" right after activating).
fn days_left(expires: i64, now: i64) -> u32 {
    if expires <= now { 0 } else { ((expires - now + 86_399) / 86_400).min(u32::MAX as i64) as u32 }
}

fn expiry_of(s: &StoredLicense) -> Option<i64> {
    let text = s.expires_at.as_deref()?;
    let parsed = parse_rfc3339(text);
    if parsed.is_none() {
        // Never lock anyone out over a date we can't read.
        eprintln!("[license] couldn't read expires_at {text:?}; ignoring it");
    }
    parsed
}

/// A trial whose end date had passed when the app started.
fn trial_ended(s: &StoredLicense) -> bool {
    kind_of(&s.benefit_id) == Some("trial") && expiry_of(s).is_some_and(|end| end <= launched_at())
}

/// Debug builds only: lets a test point the app at a local stand-in server.
/// Release builds ignore it, so nobody can redirect a shipped app to a fake
/// "always say yes" server.
fn api_base() -> String {
    #[cfg(debug_assertions)]
    if let Ok(url) = std::env::var("POLAR_API_BASE_OVERRIDE") {
        return url.trim_end_matches('/').to_string();
    }
    env().api_base.to_string()
}

fn file_path(dir: &Path) -> PathBuf { dir.join(FILE_NAME) }

/// A stable, anonymous fingerprint of this computer. The OS machine ID
/// (IOPlatformUUID on macOS, MachineGuid on Windows, /etc/machine-id on
/// Linux) is hashed so the raw ID is never stored or sent to Polar.
fn machine_fingerprint() -> String {
    // Tests pretend to be a different computer by setting this.
    #[cfg(test)]
    let raw = std::env::var("LICENSE_TEST_MACHINE").unwrap_or_else(|_| machine_uid::get().unwrap_or_else(|_| "unknown-machine".into()));
    #[cfg(not(test))]
    let raw = machine_uid::get().unwrap_or_else(|_| "unknown-machine".into());
    let mut h = Sha256::new();
    h.update(b"polar-license-v1:");
    h.update(raw.as_bytes());
    format!("{:x}", h.finalize())
}

/// Human-readable name that shows up in the Polar dashboard and customer
/// portal next to the activation, e.g. "Cyruss-MacBook-Pro".
fn machine_label() -> String {
    let host = gethostname::gethostname().to_string_lossy().to_string();
    let host = host.trim_end_matches(".local").trim();
    let host = if host.is_empty() { "Unnamed computer" } else { host };
    host.chars().take(80).collect()
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(NETWORK_TIMEOUT)
        .user_agent(concat!(env!("CARGO_PKG_NAME"), "/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| format!("Couldn't start the network client: {e}"))
}

// ── Reading the saved license ───────────────────────────────────────────

/// Returns the saved record (active, revoked or an ended trial) only if it
/// was made by THIS build's Polar environment, for THIS app's paid or trial
/// benefit, on THIS computer.
fn load_record(dir: &Path) -> Option<StoredLicense> {
    let text = fs::read_to_string(file_path(dir)).ok()?;
    let s: StoredLicense = serde_json::from_str(&text).ok()?;
    let e = env();
    let ok = s.version == FILE_VERSION
        && s.environment == e.name
        && s.organization_id == e.organization_id
        && kind_of(&s.benefit_id).is_some()
        && s.machine == machine_fingerprint();
    ok.then_some(s)
}

/// The saved license, only if it's usable now (not revoked, not an ended trial).
fn load(dir: &Path) -> Option<StoredLicense> {
    load_record(dir).filter(|s| !s.revoked && !trial_ended(s))
}

pub fn status(dir: &Path) -> LicenseStatus {
    let e = env();
    let record = load_record(dir);
    let ended = record.as_ref().is_some_and(trial_ended);
    // What the "License required" window describes: a revoked key or an
    // ended trial (which says so instead of "deactivated").
    let inactive = record.as_ref().filter(|s| s.revoked || ended).cloned();
    let saved = record.filter(|s| !s.revoked && !trial_ended(s));
    let kind = saved.as_ref().and_then(|s| kind_of(&s.benefit_id));
    let trial_days_left = match (&saved, kind) {
        (Some(s), Some("trial")) => expiry_of(s).map(|end| days_left(end, unix_now())),
        _ => None,
    };
    LicenseStatus {
        licensed: saved.is_some(),
        configured: is_configured(e),
        environment: e.name.to_string(),
        label: saved.as_ref().map(|s| s.label.clone()),
        display_key: saved.as_ref().map(|s| s.display_key.clone()),
        activated_at: saved.as_ref().map(|s| s.activated_at.clone()),
        kind: kind.map(str::to_string),
        expires_at: saved.as_ref().and_then(|s| s.expires_at.clone()),
        trial_days_left,
        trial_ended: ended,
        this_computer: machine_label(),
        deactivated: inactive.is_some() && !ended,
        previous_key: inactive.as_ref().map(|s| s.display_key.clone()),
        previous_activated_at: inactive.as_ref().map(|s| s.activated_at.clone()),
    }
}

/// Write to a temp file, then rename: a crash mid-write can never leave a
/// half-written license.json behind.
fn save(dir: &Path, s: &StoredLicense) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("Couldn't create {}: {e}", dir.display()))?;
    let tmp = dir.join(format!("{FILE_NAME}.tmp"));
    let json = serde_json::to_string_pretty(s).map_err(|e| e.to_string())?;
    fs::write(&tmp, json).map_err(|e| format!("Couldn't write license file: {e}"))?;
    fs::rename(&tmp, file_path(dir)).map_err(|e| format!("Couldn't save license file: {e}"))
}

// ── Turning Polar's answers into sentences a user understands ──────────

fn detail_text(body: &str) -> String {
    match serde_json::from_str::<PolarError>(body).map(|p| p.detail) {
        Ok(serde_json::Value::String(s)) => s,
        Ok(serde_json::Value::Array(items)) => items
            .iter()
            .filter_map(|i| i.get("msg").and_then(|m| m.as_str()))
            .collect::<Vec<_>>()
            .join("; "),
        _ => body.chars().take(200).collect(),
    }
}

fn support_line() -> String {
    format!("Need help? Contact {}.", license_config::SUPPORT_CONTACT)
}

/// Customer-facing wording. Polar's raw reply is written to the log
/// (Terminal) for you, never shown to the customer.
const EXPIRED: &str = "This license key has expired. If it was a trial key, the trial is over: paste the license key from your purchase to keep using the app.";

/// Polar answers 403 "License key has expired." for a key past its date.
fn is_expired_reply(status: u16, body: &str) -> bool {
    status == 403 && detail_text(body).to_lowercase().contains("expired")
}

fn explain_activation_error(status: u16, body: &str) -> String {
    let detail = detail_text(body);
    eprintln!("[license] activation refused: {status} {detail}");
    let lower = detail.to_lowercase();
    let msg = match status {
        403 if lower.contains("expired") => EXPIRED.to_string(),
        403 if lower.contains("limit") => "This license key is already activated on another computer. Each key works on one computer at a time. To move it here, open the app on the other computer and click \"Release this machine\" in the License section, then try again.".to_string(),
        403 => "This license key is no longer active.".to_string(),
        404 => {
            let mut m = "That license key wasn't recognized. Check that you pasted the whole key.".to_string();
            if cfg!(debug_assertions) {
                m.push_str(&format!(" (Test build: using {} Polar.)", env().name));
            }
            m
        }
        _ => "Activation didn't work. Try again in a moment.".to_string(),
    };
    format!("{msg} {}", support_line())
}

fn network_error(e: reqwest::Error) -> String {
    eprintln!("[license] network error: {e}");
    if e.is_timeout() {
        "The license server didn't answer. Check your internet connection and try again.".into()
    } else {
        "Couldn't connect to the license server. Check your internet connection and try again.".into()
    }
}

/// What a validate call found.
#[derive(Debug)]
enum Validity {
    /// Polar confirmed it. `Some(date_or_none)` when the reply carried
    /// expires_at; `None` when the field was missing (keep what's saved).
    Valid(Option<Option<String>>),
    /// Polar said 404 ResourceNotFound; `expired` when its reason says so.
    Gone { expired: bool },
}

/// Asks Polar whether a saved activation is still valid.
/// Valid, Gone (revoked, disabled, expired or released), or Err = no clear
/// answer (offline, outage…).
async fn validate(saved: &StoredLicense) -> Result<Validity, String> {
    let body = serde_json::json!({
        "key": saved.key,
        "organization_id": saved.organization_id,
        "activation_id": saved.activation_id,
        "benefit_id": saved.benefit_id,
    });
    let response = client()?
        .post(format!("{}/v1/customer-portal/license-keys/validate", api_base()))
        .json(&body)
        .send()
        .await
        .map_err(|e| { eprintln!("[license] validate network error: {e}"); "offline or unreachable".to_string() })?;
    let code = response.status().as_u16();
    let text = response.text().await.unwrap_or_default();
    match code {
        200 => {
            let v: serde_json::Value = serde_json::from_str(&text).unwrap_or_default();
            Ok(Validity::Valid(match v.get("expires_at") {
                Some(serde_json::Value::String(s)) => Some(Some(s.clone())),
                Some(serde_json::Value::Null) => Some(None),
                _ => None,
            }))
        }
        404 if serde_json::from_str::<PolarError>(&text).map(|p| p.error == "ResourceNotFound").unwrap_or(false) => {
            Ok(Validity::Gone { expired: detail_text(&text).to_lowercase().contains("expired") })
        }
        404 => Err("unexpected 404 response".into()),
        other => Err(format!("Polar answered {other}")),
    }
}

// ── Reclaim: recover this computer's own activation ─────────────────────
//
// Polar refuses a new activation once the key's limit is reached, even when
// the activation holding the slot belongs to THIS computer (its license file
// was lost: app data deleted, app or OS reinstalled). Every activation stores
// this computer's hashed machine ID in its metadata (meta.machine), so the
// key-delivery Worker can find and release the activations that are this
// computer's own, after which we activate again. A different computer has a
// different hash and is never released. Same logic on macOS, Windows, Linux.

fn reclaim_base() -> Option<String> {
    #[cfg(test)]
    if let Ok(url) = std::env::var("LICENSE_TEST_RECLAIM_URL") {
        return Some(url);
    }
    let url = env().reclaim_url.trim();
    (!url.is_empty() && !url.starts_with("PASTE")).then(|| url.trim_end_matches('/').to_string())
}

#[derive(Debug, PartialEq)]
enum Reclaim {
    /// The Worker released this computer's own activation(s): activate again.
    Released,
    /// The key is revoked, disabled or expired.
    KeyInactive,
    /// Nothing of this computer's to release (really another computer), or
    /// the Worker isn't set up / reachable.
    Nothing,
}

async fn reclaim_own_activation(key: &str, machine: &str) -> Reclaim {
    let Some(base) = reclaim_base() else { return Reclaim::Nothing };
    let Ok(client) = client() else { return Reclaim::Nothing };
    let response = client
        .post(format!("{base}/api/reclaim"))
        .json(&serde_json::json!({ "key": key, "machine": machine }))
        .send()
        .await;
    let Ok(response) = response else {
        eprintln!("[license] reclaim: Worker unreachable");
        return Reclaim::Nothing;
    };
    let body: serde_json::Value = response.json().await.unwrap_or_default();
    eprintln!("[license] reclaim: {body}");
    match body.get("state").and_then(|v| v.as_str()) {
        Some("reclaimed") => Reclaim::Released,
        Some("inactive") => Reclaim::KeyInactive,
        _ => Reclaim::Nothing,
    }
}

async fn request_activation(e: &PolarEnvironment, key: &str, label: &str, machine: &str) -> Result<(u16, String), String> {
    let body = serde_json::json!({
        "key": key,
        "organization_id": e.organization_id,
        "label": label,
        "meta": { "machine": machine, "app_version": env!("CARGO_PKG_VERSION") },
    });
    let response = client()?
        .post(format!("{}/v1/customer-portal/license-keys/activate", api_base()))
        .json(&body)
        .send()
        .await
        .map_err(network_error)?;
    let code = response.status().as_u16();
    let text = response.text().await.map_err(network_error)?;
    Ok((code, text))
}

// ── The two network calls ───────────────────────────────────────────────

pub async fn activate(dir: &Path, raw_key: &str) -> Result<LicenseStatus, String> {
    let e = env();
    if !is_configured(e) {
        return Err(format!(
            "This build has no Polar IDs for the {} environment yet. Fill them in src-tauri/src/license_config.rs and rebuild.",
            e.name
        ));
    }
    let key = raw_key.trim();
    if key.is_empty() {
        return Err("Paste your license key first.".into());
    }

    // Already licensed: nothing to do, unless this is a trial and the
    // customer entered a different key (upgrading to the paid version). The
    // trial stays in place until the new key has been activated.
    let current = load(dir);
    if let Some(cur) = &current {
        if cur.key == key || kind_of(&cur.benefit_id) == Some("paid") {
            return Ok(status(dir));
        }
    }

    // This computer had this key before and Polar later said it was gone, or
    // its trial ended. If the key has been reinstated (or the trial extended),
    // reuse that same activation, so the computer doesn't get blocked by its
    // own old activation.
    let previous = load_record(dir).filter(|r| (r.revoked || trial_ended(r)) && r.key == key);
    if let Some(mut rec) = previous.clone() {
        if let Ok(Validity::Valid(expiry)) = validate(&rec).await {
            if let Some(date) = expiry {
                rec.expires_at = date;
            }
            rec.revoked = false;
            if !trial_ended(&rec) {
                save(dir, &rec)?;
                return Ok(status(dir));
            }
        }
    }

    let machine = machine_fingerprint();
    let label = machine_label();
    let (mut code, mut text) = request_activation(e, key, &label, &machine).await?;

    // "Limit reached" might be this computer's own lost activation: ask the
    // Worker to release it (only if it's this computer's), then try once more.
    // This includes a key that was revoked and then re-enabled: Polar keeps
    // counting the old activation but no longer accepts it, so only the
    // Worker can tell "re-enabled, release my old slot" from "still revoked".
    let limit_reached = code == 403 && detail_text(&text).to_lowercase().contains("limit");
    if limit_reached {
        match reclaim_own_activation(key, &machine).await {
            Reclaim::Released => (code, text) = request_activation(e, key, &label, &machine).await?,
            Reclaim::KeyInactive => {
                // This computer's own record says it was a trial that ended.
                if previous.as_ref().is_some_and(trial_ended) {
                    return Err(format!("{EXPIRED} {}", support_line()));
                }
                return Err(format!("This license key has been deactivated. {}", support_line()));
            }
            Reclaim::Nothing => {}
        }
    }

    if code != 200 {
        // Only reached when the Worker couldn't decide (not set up or
        // unreachable). Same key + this computer's own old activation holds
        // the slot → best available explanation is that it was deactivated.
        if code == 403 && previous.is_some() && !is_expired_reply(code, &text) {
            eprintln!("[license] activation refused after revocation: {}", detail_text(&text));
            return Err(format!("This license key has been deactivated. {}", support_line()));
        }
        return Err(explain_activation_error(code, &text));
    }

    let activation: ActivationResponse = serde_json::from_str(&text)
        .map_err(|err| format!("Polar's answer couldn't be read ({err})."))?;

    // A real key, but for a different product in the same organization:
    // hand the slot straight back so the customer doesn't lose it.
    let Some(kind) = kind_of(&activation.license_key.benefit_id) else {
        let _ = deactivate_remote(key, &activation.id).await;
        return Err(format!("This license key is for a different product. Check that you're using the key from this app's purchase. {}", support_line()));
    };

    let stored = StoredLicense {
        version: FILE_VERSION,
        environment: e.name.to_string(),
        organization_id: e.organization_id.to_string(),
        benefit_id: activation.license_key.benefit_id.clone(),
        key: key.to_string(),
        display_key: activation.license_key.display_key,
        activation_id: activation.id,
        label: activation.label,
        machine,
        activated_at: activation.created_at,
        revoked: false,
        expires_at: activation.license_key.expires_at,
    };
    save(dir, &stored)?;
    eprintln!("[license] activated ({kind} key)");

    // Upgraded from a trial: give the trial's slot back (best effort; the
    // new key is already saved either way).
    if let Some(trial) = current {
        match deactivate_remote(&trial.key, &trial.activation_id).await {
            Ok(()) => eprintln!("[license] released the trial's activation"),
            Err(_) => eprintln!("[license] couldn't release the trial's activation (ignored)"),
        }
    }
    Ok(status(dir))
}

async fn deactivate_remote(key: &str, activation_id: &str) -> Result<(), String> {
    let body = serde_json::json!({
        "key": key,
        "organization_id": env().organization_id,
        "activation_id": activation_id,
    });
    let response = client()?
        .post(format!("{}/v1/customer-portal/license-keys/deactivate", api_base()))
        .json(&body)
        .send()
        .await
        .map_err(network_error)?;
    match response.status().as_u16() {
        204 => Ok(()),
        // Already released (e.g. from the customer portal) — that's the goal anyway.
        404 => Ok(()),
        code => {
            let text = response.text().await.unwrap_or_default();
            eprintln!("[license] release refused: {code} {}", detail_text(&text));
            Err(format!("Couldn't release this computer right now. Try again in a moment. {}", support_line()))
        }
    }
}

/// "Release this machine". The local file is deleted only after Polar
/// confirms, so a failed network call never strands the activation slot.
pub async fn deactivate(dir: &Path) -> Result<(), String> {
    let saved = load(dir).ok_or("This computer has no active license to release.")?;
    deactivate_remote(&saved.key, &saved.activation_id).await?;
    fs::remove_file(file_path(dir)).map_err(|e| {
        eprintln!("[license] couldn't delete license file: {e}");
        "This computer was released, but its license file couldn't be removed. Restart the app.".to_string()
    })
}

// ── The launch-time background re-check ────────────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub enum RecheckOutcome {
    /// Polar said 200: the key and this activation are still good.
    StillValid,
    /// Polar said 200 for a trial key; whole days left.
    TrialValid(u32),
    /// Polar said the trial key has expired. Marked like Revoked; the next
    /// launch says "Your trial has ended".
    TrialEnded,
    /// Polar said 404 ResourceNotFound: revoked, disabled, expired, or the
    /// activation was released. The record is kept but marked revoked, so the
    /// next launch asks for a key.
    Revoked,
    /// No license on disk — nothing to check.
    NotLicensed,
    /// Couldn't get a clear answer (offline, timeout, Polar error…).
    /// Nothing was changed.
    Inconclusive(String),
}

impl RecheckOutcome {
    /// One sentence for the License card.
    pub fn describe(&self) -> String {
        match self {
            Self::StillValid => "License confirmed.".into(),
            Self::TrialValid(0) => "Trial confirmed: it ends today.".into(),
            Self::TrialValid(1) => "Trial confirmed: 1 day left.".into(),
            Self::TrialValid(n) => format!("Trial confirmed: {n} days left."),
            Self::TrialEnded => format!("Your trial has ended. The app keeps working until you close it; next time it opens, it will ask for a license key. {}", support_line()),
            Self::Revoked => format!("This license has been deactivated. The app keeps working until you close it; next time it opens, it will ask for a license key. {}", support_line()),
            Self::NotLicensed => "Not activated.".into(),
            Self::Inconclusive(_) => "License not checked this time (no connection). Nothing changed.".into(),
        }
    }
}

/// Asks Polar whether the saved key + activation are still valid. Only a
/// genuine JSON `ResourceNotFound` reply counts as "revoked": a captive Wi-Fi
/// page, a proxy error, or a Polar outage can never remove a license.
pub async fn recheck(dir: &Path) -> RecheckOutcome {
    let Some(saved) = load(dir) else { return RecheckOutcome::NotLicensed };
    // Only touch the record we checked, not one written since.
    let same = |s: &StoredLicense| s.activation_id == saved.activation_id;
    match validate(&saved).await {
        Ok(Validity::Valid(expiry)) => {
            // A changed expiry date (e.g. you extended a trial) is saved.
            if let Some(date) = expiry {
                if date != saved.expires_at {
                    if let Some(mut current) = load(dir).filter(same) {
                        current.expires_at = date;
                        let _ = save(dir, &current);
                    }
                }
            }
            let s = status(dir);
            match (s.kind.as_deref(), s.trial_days_left) {
                (Some("trial"), Some(days)) => RecheckOutcome::TrialValid(days),
                _ => RecheckOutcome::StillValid,
            }
        }
        Ok(Validity::Gone { expired }) => {
            // Polar's reason, or the saved date (the clock may be off, so
            // either is enough).
            let end = expiry_of(&saved);
            let trial_over = kind_of(&saved.benefit_id) == Some("trial")
                && (expired || end.is_some_and(|end| end <= unix_now()));
            // Mark revoked, but keep the record (activation ID) — see
            // StoredLicense::revoked.
            if let Some(mut current) = load(dir).filter(same) {
                current.revoked = true;
                // Polar says the trial expired but the saved date is later:
                // pull it in, so the next launch says "trial ended".
                if trial_over && !end.is_some_and(|end| end <= unix_now()) {
                    current.expires_at = Some(format_rfc3339(unix_now()));
                }
                let _ = save(dir, &current);
            }
            if trial_over { RecheckOutcome::TrialEnded } else { RecheckOutcome::Revoked }
        }
        Err(why) => RecheckOutcome::Inconclusive(why),
    }
}

// ── Tests: run with `cargo test` in src-tauri ───────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    const SUPPORT: &str = "Need help? Contact";

    #[test]
    fn limit_message_is_plain_and_accurate() {
        let msg = explain_activation_error(403, r#"{"error":"NotPermitted","detail":"License key activation limit already reached"}"#);
        assert!(msg.starts_with("This license key is already activated on another computer."), "{msg}");
        assert!(msg.contains(SUPPORT) && !msg.contains("Polar:"), "{msg}");
    }

    #[test]
    fn not_found_message_hides_polar_text() {
        let msg = explain_activation_error(404, r#"{"error":"ResourceNotFound","detail":"Not found"}"#);
        assert!(msg.starts_with("That license key wasn't recognized."), "{msg}");
        assert!(!msg.contains("Polar:"), "{msg}");
    }

    #[test]
    fn unexpected_errors_stay_generic() {
        let msg = explain_activation_error(422, r#"{"detail":[{"msg":"Input should be a valid UUID"}]}"#);
        assert!(msg.starts_with("Activation didn't work.") && !msg.contains("UUID"), "{msg}");
    }

    #[test]
    fn fingerprint_is_stable_and_hashed() {
        let a = machine_fingerprint();
        assert_eq!(a, machine_fingerprint());
        assert_eq!(a.len(), 64);
    }

    async fn polar_activation_count(key: &str) -> u64 {
        let v: serde_json::Value = reqwest::get(format!("http://127.0.0.1:8787/mock/count?key={key}"))
            .await.unwrap().json().await.unwrap();
        v["activations"].as_u64().unwrap()
    }

    async fn seller(action: &str, key: &str) {
        reqwest::Client::new()
            .post(format!("http://127.0.0.1:8787/mock/{action}"))
            .json(&serde_json::json!({ "key": key }))
            .send().await.unwrap();
    }

    /// Full scenarios against tools/mock-polar.py (repo root) on port 8787 (skipped
    /// when it isn't running). Each step prints what a customer would see.
    #[test]
    fn customer_scenarios_against_mock_polar() {
        if std::net::TcpStream::connect("127.0.0.1:8787").is_err() {
            eprintln!("mock-polar not running; skipping");
            return;
        }
        let dir = std::env::temp_dir().join(format!("polar-license-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let show = |step: &str, text: &str| println!("\n[{step}]\n  {text}");
        tauri::async_runtime::block_on(async {
            // ── Basics ──
            let e = activate(&dir, "NOPE").await.unwrap_err();
            show("typo'd key", &e);
            assert!(e.starts_with("That license key wasn't recognized."));

            let e = activate(&dir, "OTHER-PRODUCT-KEY").await.unwrap_err();
            show("key for another product", &e);
            assert!(e.starts_with("This license key is for a different product."));

            let s = activate(&dir, "  GOOD-KEY \n").await.expect("activates");
            assert!(s.licensed);
            show("good key", "activated");

            assert_eq!(recheck(&dir).await, RecheckOutcome::StillValid);
            show("launch check while valid", &RecheckOutcome::StillValid.describe());

            std::env::set_var("POLAR_API_BASE_OVERRIDE", "http://127.0.0.1:9");
            let r = recheck(&dir).await;
            std::env::remove_var("POLAR_API_BASE_OVERRIDE");
            assert!(matches!(r, RecheckOutcome::Inconclusive(_)) && status(&dir).licensed);
            show("launch check offline", &r.describe());

            // ── YOUR SEQUENCE: activate → seller revokes → relaunch → relaunch → enter key ──
            seller("revoke", "GOOD-KEY").await;
            let r = recheck(&dir).await;
            assert_eq!(r, RecheckOutcome::Revoked);
            show("launch after seller revokes (License card)", &r.describe());
            assert!(!status(&dir).licensed, "next launch asks for a key");

            let e = activate(&dir, "GOOD-KEY").await.unwrap_err();
            show("re-entering the REVOKED key on the same computer", &e);
            assert!(e.starts_with("This license key has been deactivated."), "must not say 'another computer': {e}");

            // ── YOUR SUNDAY TEST: seller re-enables the key → same computer
            //    enters it again. Real Polar no longer accepts the OLD
            //    activation but still counts it, so the Worker must release it.
            seller("reinstate", "GOOD-KEY").await;
            let s = activate(&dir, "GOOD-KEY").await.expect("re-enabled key activates again on the same computer");
            assert!(s.licensed);
            assert_eq!(polar_activation_count("GOOD-KEY").await, 1, "old activation released, new one made");
            show("re-entering the key after the seller re-enables it", "activated (Worker released the old activation)");
            assert_eq!(recheck(&dir).await, RecheckOutcome::StillValid);

            // ── A second computer with the same key ──
            let other = dir.join("other-computer");
            std::env::set_var("LICENSE_TEST_MACHINE", "a-different-computer");
            let e = activate(&other, "GOOD-KEY").await.unwrap_err();
            std::env::remove_var("LICENSE_TEST_MACHINE");
            show("same key on a second computer", &e);
            assert!(e.starts_with("This license key is already activated on another computer."), "reclaim must not release another computer's activation: {e}");
            assert!(status(&dir).licensed);

            // ── Copied license file must not unlock another machine ──
            let text = fs::read_to_string(file_path(&dir)).unwrap();
            let mut v: serde_json::Value = serde_json::from_str(&text).unwrap();
            let real = v["machine"].clone();
            v["machine"] = serde_json::json!("0".repeat(64));
            fs::write(file_path(&dir), v.to_string()).unwrap();
            assert!(!status(&dir).licensed);
            v["machine"] = real;
            fs::write(file_path(&dir), v.to_string()).unwrap();

            // ── Release → key moves to the second computer ──
            deactivate(&dir).await.expect("release works");
            assert!(!status(&dir).licensed);
            std::env::set_var("LICENSE_TEST_MACHINE", "a-different-computer");
            assert!(activate(&other, "GOOD-KEY").await.expect("moves to second computer").licensed);
            std::env::remove_var("LICENSE_TEST_MACHINE");
            show("release here, activate on the second computer", "activated");

            // ── RECLAIM: same computer, license file lost (app data deleted,
            //    app reinstalled, macOS reinstalled) ──
            let wiped = dir.join("wiped-computer");
            activate(&wiped, "GOOD-KEY-2").await.expect("activates");
            assert_eq!(polar_activation_count("GOOD-KEY-2").await, 1);
            fs::remove_file(file_path(&wiped)).unwrap(); // the wipe
            assert!(!status(&wiped).licensed, "after the wipe the popup appears");
            let s = activate(&wiped, "GOOD-KEY-2").await.expect("same computer reclaims its own activation");
            assert!(s.licensed);
            assert_eq!(polar_activation_count("GOOD-KEY-2").await, 1, "old activation released, new one made: still 1");
            show("license file lost, same computer enters key again", "activated (Worker released this computer's old activation)");

            // ── Wipe + Worker unreachable → falls back to the plain message ──
            fs::remove_file(file_path(&wiped)).unwrap();
            std::env::set_var("LICENSE_TEST_RECLAIM_URL", "http://127.0.0.1:9");
            let e = activate(&wiped, "GOOD-KEY-2").await.unwrap_err();
            std::env::remove_var("LICENSE_TEST_RECLAIM_URL");
            show("license file lost + Worker unreachable", &e);
            assert!(e.starts_with("This license key is already activated on another computer."));

            // ── Wipe + key revoked → can't be reclaimed, says deactivated ──
            seller("revoke", "GOOD-KEY-2").await;
            let e = activate(&wiped, "GOOD-KEY-2").await.unwrap_err();
            show("license file lost + key revoked", &e);
            assert!(e.starts_with("This license key has been deactivated."), "{e}");
            assert_eq!(polar_activation_count("GOOD-KEY-2").await, 1, "revoked key's activation not released");

            // ── PAID vs TRIAL ──
            let paid = dir.join("paid-kind");
            let s = activate(&paid, "GOOD-KEY-3").await.expect("paid key activates");
            assert_eq!(s.kind.as_deref(), Some("paid"));
            assert!(s.expires_at.is_none() && s.trial_days_left.is_none() && !s.trial_ended);
            deactivate(&paid).await.unwrap();

            let trial = dir.join("trial-computer");
            let s = activate(&trial, "TRIAL-KEY").await.expect("trial key activates");
            assert_eq!(s.kind.as_deref(), Some("trial"));
            assert_eq!(s.trial_days_left, Some(14));
            let end = parse_rfc3339(s.expires_at.as_deref().unwrap()).unwrap();
            show("trial key", &format!("activated: trial, 14 days left, ends {}", s.expires_at.unwrap()));
            assert_eq!(recheck(&trial).await, RecheckOutcome::TrialValid(14));
            show("launch check on a trial", &RecheckOutcome::TrialValid(14).describe());

            // Launch on day 10 → 4 days left.
            std::env::set_var("LICENSE_TEST_CLOCK", (end - 4 * 86_400 + 60).to_string());
            assert_eq!(status(&trial).trial_days_left, Some(4));

            // Launch after the end date, offline → gate says the trial ended.
            std::env::set_var("LICENSE_TEST_CLOCK", (end + 86_400).to_string());
            std::env::set_var("POLAR_API_BASE_OVERRIDE", "http://127.0.0.1:9");
            let s = status(&trial);
            assert!(!s.licensed && s.trial_ended && !s.deactivated, "{s:?}");
            assert_eq!(s.previous_key.as_deref(), Some("****-AL-KEY"));
            assert_eq!(recheck(&trial).await, RecheckOutcome::NotLicensed);
            std::env::remove_var("POLAR_API_BASE_OVERRIDE");
            std::env::remove_var("LICENSE_TEST_CLOCK");
            show("launch after the trial ended (offline)", "License required window: Your trial has ended");

            // Polar expires it; a session launched before the end checks.
            seller("expire", "TRIAL-KEY").await;
            let r = recheck(&trial).await;
            assert_eq!(r, RecheckOutcome::TrialEnded);
            show("launch check after Polar expired the trial", &r.describe());
            // The next launch, a minute later.
            let real_now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs() as i64;
            std::env::set_var("LICENSE_TEST_CLOCK", (real_now + 60).to_string());
            let s = status(&trial);
            assert!(!s.licensed && s.trial_ended, "next launch: trial ended, not deactivated: {s:?}");
            let e = activate(&trial, "TRIAL-KEY").await.unwrap_err();
            std::env::remove_var("LICENSE_TEST_CLOCK");
            show("re-entering the ended trial key", &e);
            assert!(e.starts_with("This license key has expired."), "{e}");

            // Upgrade on a running trial: typo keeps the trial; paid replaces it.
            let upgrade = dir.join("upgrade-computer");
            assert_eq!(activate(&upgrade, "TRIAL-KEY-2").await.unwrap().kind.as_deref(), Some("trial"));
            assert!(activate(&upgrade, "NOPE").await.is_err());
            assert_eq!(status(&upgrade).kind.as_deref(), Some("trial"));
            let s = activate(&upgrade, "GOOD-KEY-3").await.expect("upgrade to paid");
            assert_eq!(s.kind.as_deref(), Some("paid"));
            assert_eq!(polar_activation_count("TRIAL-KEY-2").await, 0, "trial slot released");
            show("upgrade from trial to paid", "activated (paid); the trial's activation was released");
            assert_eq!(activate(&upgrade, "TRIAL-KEY").await.unwrap().kind.as_deref(), Some("paid"), "paid: a trial key changes nothing");

            // Paid works offline long after any trial date.
            std::env::set_var("LICENSE_TEST_CLOCK", (end + 400 * 86_400).to_string());
            assert!(status(&upgrade).licensed);
            std::env::remove_var("LICENSE_TEST_CLOCK");
        });
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn dates_parse_and_format() {
        assert_eq!(parse_rfc3339("2026-12-11T20:41:00.123456Z"), Some(1_797_021_660));
        assert_eq!(parse_rfc3339("2026-12-11T21:41:00+01:00"), Some(1_797_021_660));
        assert_eq!(parse_rfc3339("soon"), None);
        assert_eq!(format_rfc3339(1_797_021_660), "2026-12-11T20:41:00Z");
        assert_eq!(days_left(100 + 14 * 86_400 - 5, 100), 14);
        assert_eq!(days_left(100, 200), 0);
    }
}
