//! The licensing logic, independent of Tauri.
//!
//! [`Licensing`] is what the Tauri plugin uses internally. It can also be
//! used on its own from any Rust app: give it a [`Config`] and the folder to
//! store the license file in.
//!
//! # Lifecycle
//!
//! 1. **Activate (once per computer).** The customer pastes their key. Polar
//!    records an *activation* for this computer and returns its ID. We save
//!    it in `license.json`, bound to this computer's fingerprint.
//! 2. **Every launch.** [`Licensing::status`] reads the file. No network:
//!    the app starts immediately, online or not.
//! 3. **Launch check (background).** [`Licensing::launch_check`] asks Polar
//!    whether the activation is still valid. Only a genuine Polar "not
//!    found" (revoked, disabled, expired, released) marks the file revoked,
//!    which takes effect at the *next* launch. Anything unclear changes
//!    nothing, so licensing can never interrupt a running session.
//! 4. **Release.** [`Licensing::release`] frees this computer's slot so the
//!    key can move to another computer.
//!
//! # Paid and trial keys
//!
//! A key belongs to one Polar benefit. The paid benefit's keys are
//! [`LicenseKind::Paid`]; if a trial benefit is configured, its keys are
//! [`LicenseKind::Trial`]. The kind is decided by the benefit ID Polar
//! reports, never by the key's text.
//!
//! A trial key carries Polar's `expires_at`, saved in `license.json`. The
//! trial ends at the first launch on or after that date, **even offline**,
//! because the comparison is with the computer's clock, not with Polar. It
//! never ends in the middle of a session: the date is compared with the
//! moment this engine was created (the app's launch). A paid key normally
//! has no expiry, so a paid computer keeps working offline indefinitely.
//!
//! While on a trial, entering a paid key upgrades in place: the paid key is
//! activated, the trial's activation is released, and the file is replaced.
//!
//! # "Limit reached" and reclaim
//!
//! Polar refuses a new activation when every slot is taken, even when the
//! activation holding the slot belongs to *this* computer (its license file
//! was lost: app data deleted, app reinstalled). If a reclaim Worker is
//! configured, the plugin asks it to release activations on that key whose
//! `meta.machine` equals this computer's fingerprint, then activates again.
//! A different computer has a different fingerprint and is never released.

use crate::config::Config;
use crate::datetime;
use crate::fingerprint;
use crate::messages as msg;
use crate::models::{
    ErrorKind, LaunchCheck, LaunchState, LicenseError, LicenseKind, LicenseStatus,
};
use crate::polar::{self, ExpiryInReply, Reply};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

/// License file format version. Bump only with a migration. (`expires_at`
/// was added without a bump: older files simply don't have it.)
const FILE_VERSION: u32 = 1;

/// What is saved on disk (`license.json`).
#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredLicense {
    version: u32,
    environment: String,
    organization_id: String,
    /// The benefit this key belongs to: the paid one or the trial one.
    benefit_id: String,
    key: String,
    display_key: String,
    activation_id: String,
    label: String,
    machine: String,
    activated_at: String,
    /// Set when the launch check finds the activation gone. The record is
    /// kept (not deleted) so the computer still knows its own activation ID.
    #[serde(default)]
    revoked: bool,
    /// Polar's expiry date for this key (trial keys), if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    expires_at: Option<String>,
    /// When Polar last confirmed this activation (Unix seconds).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    checked_at: Option<i64>,
}

/// Result of asking the reclaim Worker for help.
#[derive(Debug, PartialEq, Eq)]
enum Reclaim {
    /// This computer's own activation(s) were released: activate again.
    Released,
    /// The key is revoked, disabled or expired.
    KeyInactive,
    /// Nothing of this computer's to release, or no Worker / no answer.
    Nothing,
}

/// What a validate call found.
#[derive(Debug)]
enum Validity {
    /// Polar confirmed the activation; carries what it said about expiry.
    Valid(ExpiryInReply),
    /// A genuine Polar "not found": revoked, disabled, expired or released.
    /// `expired` when Polar's reason says the key has expired.
    Gone { expired: bool },
}

/// The licensing engine for one app.
#[derive(Debug, Clone)]
pub struct Licensing {
    config: Config,
    dir: PathBuf,
    machine: String,
    /// When this engine was created (Unix seconds): the app's launch. A
    /// trial ends at the first launch on or after its expiry date.
    launched_at: i64,
    /// Test override for "now" (Unix seconds).
    fixed_now: Option<i64>,
}

impl Licensing {
    /// `dir` is where `license.json` lives (the plugin uses the app's
    /// app-data folder, e.g. `~/Library/Application Support/<identifier>`).
    pub fn new(config: Config, dir: impl Into<PathBuf>) -> Self {
        Self {
            config,
            dir: dir.into(),
            machine: fingerprint::machine_fingerprint(),
            launched_at: datetime::unix_now(),
            fixed_now: None,
        }
    }

    /// Pretend to be a different computer. For tests only.
    #[doc(hidden)]
    pub fn with_machine_fingerprint(mut self, fingerprint: impl Into<String>) -> Self {
        self.machine = fingerprint.into();
        self
    }

    /// Pretend the app launched (and "now" is) at this Unix time. For tests
    /// only: simulates the computer's clock moving past a trial's end.
    #[doc(hidden)]
    pub fn with_clock(mut self, unix_seconds: i64) -> Self {
        self.launched_at = unix_seconds;
        self.fixed_now = Some(unix_seconds);
        self
    }

    pub fn config(&self) -> &Config {
        &self.config
    }

    /// Full path of the license file.
    pub fn license_path(&self) -> PathBuf {
        self.dir.join(&self.config.file_name)
    }

    fn now(&self) -> i64 {
        self.fixed_now.unwrap_or_else(datetime::unix_now)
    }

    fn support(&self) -> Option<&str> {
        self.config.support_contact.as_deref()
    }

    fn err(&self, kind: ErrorKind, message: &str) -> LicenseError {
        LicenseError::new(kind, msg::with_support(message, self.support()))
    }

    fn log(&self, line: &str) {
        log::debug!(target: "polar_license", "{line}");
        if self.config.log_to_stderr {
            eprintln!("[polar-license] {line}");
        }
    }

    /// API base. Debug builds honor `POLAR_LICENSE_API_BASE_OVERRIDE` so a
    /// local fake Polar can be used; release builds ignore it, so a shipped
    /// app can never be pointed at an "always yes" server.
    fn api_base(&self) -> String {
        #[cfg(debug_assertions)]
        if let Ok(url) = std::env::var("POLAR_LICENSE_API_BASE_OVERRIDE") {
            return url.trim_end_matches('/').to_string();
        }
        self.config.environment.api_base.clone()
    }

    fn url(&self, path: &str) -> String {
        format!("{}{}", self.api_base(), path)
    }

    // ── Paid or trial ───────────────────────────────────────────────────

    /// Which kind a benefit ID is for this app; `None` = not this app's.
    fn kind_of(&self, benefit_id: &str) -> Option<LicenseKind> {
        let e = &self.config.environment;
        if benefit_id == e.benefit_id {
            Some(LicenseKind::Paid)
        } else if e.trial() == Some(benefit_id) {
            Some(LicenseKind::Trial)
        } else {
            None
        }
    }

    fn expiry_of(&self, rec: &StoredLicense) -> Option<i64> {
        let text = rec.expires_at.as_deref()?;
        let parsed = datetime::parse_rfc3339(text);
        if parsed.is_none() {
            // Never lock anyone out over a date we can't read.
            self.log(&format!("couldn't read expires_at {text:?}; ignoring it"));
        }
        parsed
    }

    /// A trial whose end date had passed when the app started.
    fn trial_ended(&self, rec: &StoredLicense) -> bool {
        self.kind_of(&rec.benefit_id) == Some(LicenseKind::Trial)
            && self
                .expiry_of(rec)
                .is_some_and(|end| end <= self.launched_at)
    }

    // ── Storage ─────────────────────────────────────────────────────────

    /// The saved record (active, revoked or ended), only if it was made by
    /// this environment, for this app's paid or trial benefit, on this
    /// computer.
    fn load_record(&self) -> Option<StoredLicense> {
        let text = fs::read_to_string(self.license_path()).ok()?;
        let s: StoredLicense = serde_json::from_str(&text).ok()?;
        let e = &self.config.environment;
        let ok = s.version == FILE_VERSION
            && s.environment == e.name
            && s.organization_id == e.organization_id
            && self.kind_of(&s.benefit_id).is_some()
            && s.machine == self.machine;
        ok.then_some(s)
    }

    /// The saved license, only if it's currently usable (not revoked, not
    /// an ended trial).
    fn load(&self) -> Option<StoredLicense> {
        self.load_record()
            .filter(|s| !s.revoked && !self.trial_ended(s))
    }

    /// Temp file + rename: a crash can never leave a half-written file.
    fn save(&self, record: &StoredLicense) -> Result<(), LicenseError> {
        let write = || -> std::io::Result<()> {
            fs::create_dir_all(&self.dir)?;
            let tmp = self.dir.join(format!("{}.tmp", self.config.file_name));
            fs::write(
                &tmp,
                serde_json::to_string_pretty(record).expect("serializable"),
            )?;
            fs::rename(&tmp, self.license_path())
        };
        write().map_err(|e| {
            self.log(&format!("couldn't save license file: {e}"));
            self.err(ErrorKind::Storage, msg::STORAGE)
        })
    }

    // ── Status ──────────────────────────────────────────────────────────

    /// This computer's license state. Reads the local file only; instant and
    /// offline-safe.
    pub fn status(&self) -> LicenseStatus {
        let record = self.load_record();
        let ended = record.as_ref().is_some_and(|s| self.trial_ended(s));
        let saved = record.filter(|s| !s.revoked && !self.trial_ended(s));
        let kind = saved.as_ref().and_then(|s| self.kind_of(&s.benefit_id));
        let trial_days_left = match (&saved, kind) {
            (Some(s), Some(LicenseKind::Trial)) => self
                .expiry_of(s)
                .map(|end| datetime::days_left(end, self.now())),
            _ => None,
        };
        LicenseStatus {
            licensed: saved.is_some(),
            configured: self.config.environment.is_configured(),
            environment: self.config.environment.name.clone(),
            label: saved.as_ref().map(|s| s.label.clone()),
            display_key: saved.as_ref().map(|s| s.display_key.clone()),
            activated_at: saved.as_ref().map(|s| s.activated_at.clone()),
            kind,
            expires_at: saved.as_ref().and_then(|s| s.expires_at.clone()),
            trial_days_left,
            trial_ended: ended,
        }
    }

    // ── Activate ────────────────────────────────────────────────────────

    /// Activates `raw_key` on this computer. See the module docs for the
    /// full flow, including reclaim and upgrading a trial.
    pub async fn activate(&self, raw_key: &str) -> Result<LicenseStatus, LicenseError> {
        let e = &self.config.environment;
        if !e.is_configured() {
            return Err(LicenseError::new(
                ErrorKind::NotConfigured,
                msg::NOT_CONFIGURED,
            ));
        }
        let key = raw_key.trim();
        if key.is_empty() {
            return Err(LicenseError::new(ErrorKind::EmptyKey, msg::EMPTY_KEY));
        }

        // Already licensed: nothing to do, unless this is a trial and the
        // customer entered a different key (upgrading). The trial stays in
        // place until the new key has been activated.
        let current = self.load();
        if let Some(cur) = &current {
            if cur.key == key || self.kind_of(&cur.benefit_id) == Some(LicenseKind::Paid) {
                return Ok(self.status());
            }
        }

        // This computer had this exact key before, and it was marked revoked
        // or its trial ended. If Polar accepts that activation again (key
        // re-enabled, or the trial extended), reuse it: no new slot needed.
        let previous = self
            .load_record()
            .filter(|r| (r.revoked || self.trial_ended(r)) && r.key == key);
        if let Some(mut rec) = previous.clone() {
            if let Ok(Validity::Valid(expiry)) = self.validate(&rec).await {
                if let ExpiryInReply::Reported(date) = expiry {
                    rec.expires_at = date;
                }
                rec.revoked = false;
                rec.checked_at = Some(self.now());
                if !self.trial_ended(&rec) {
                    self.save(&rec)?;
                    self.log("reused this computer's existing activation");
                    return Ok(self.status());
                }
            }
        }

        let client = polar::client(self.config.timeout)?;
        let label = fingerprint::machine_label();
        let mut reply = self.request_activation(&client, key, &label).await?;

        // "Limit reached" can be this computer's own old activation (lost
        // license file, or a key revoked then re-enabled: Polar keeps counting
        // the old activation but no longer accepts it). Only the Worker can
        // tell, because only it can see the key's activations.
        if polar::is_limit_reached(&reply) {
            self.log(&format!(
                "activation refused: {} {}",
                reply.status,
                polar::detail_text(&reply.body)
            ));
            match self.reclaim(&client, key).await {
                Reclaim::Released => reply = self.request_activation(&client, key, &label).await?,
                Reclaim::KeyInactive => {
                    // This computer's own record says it was a trial that
                    // ended: "expired" is the accurate reason.
                    let ended = previous.as_ref().is_some_and(|r| self.trial_ended(r));
                    return Err(if ended {
                        self.err(ErrorKind::Expired, msg::EXPIRED)
                    } else {
                        self.err(ErrorKind::Deactivated, msg::DEACTIVATED)
                    });
                }
                Reclaim::Nothing => {}
            }
        }

        if reply.status != 200 {
            return Err(self.explain_refusal(&reply, previous.is_some()));
        }

        let activation: polar::ActivationResponse =
            serde_json::from_str(&reply.body).map_err(|e| {
                self.log(&format!("unreadable activation reply: {e}"));
                self.err(ErrorKind::Unexpected, msg::UNEXPECTED)
            })?;

        // A real key, but for another product in the same organization: give
        // the slot straight back so the customer doesn't lose it.
        let Some(kind) = self.kind_of(&activation.license_key.benefit_id) else {
            self.log("key belongs to a different benefit; releasing it again");
            let _ = self.deactivate_remote(&client, key, &activation.id).await;
            return Err(self.err(ErrorKind::WrongProduct, msg::WRONG_PRODUCT));
        };

        self.save(&StoredLicense {
            version: FILE_VERSION,
            environment: e.name.clone(),
            organization_id: e.organization_id.clone(),
            benefit_id: activation.license_key.benefit_id,
            key: key.to_string(),
            display_key: activation.license_key.display_key,
            activation_id: activation.id,
            label: activation.label,
            machine: self.machine.clone(),
            activated_at: activation.created_at,
            revoked: false,
            expires_at: activation.license_key.expires_at,
            checked_at: Some(self.now()),
        })?;
        self.log(match kind {
            LicenseKind::Paid => "activated (paid key)",
            LicenseKind::Trial => "activated (trial key)",
        });

        // Upgraded from a trial: give the trial's slot back (best effort;
        // the new key is already saved either way).
        if let Some(trial) = current {
            match self
                .deactivate_remote(&client, &trial.key, &trial.activation_id)
                .await
            {
                Ok(()) => self.log("released the trial's activation"),
                Err(_) => self.log("couldn't release the trial's activation (ignored)"),
            }
        }
        Ok(self.status())
    }

    async fn request_activation(
        &self,
        client: &reqwest::Client,
        key: &str,
        label: &str,
    ) -> Result<Reply, LicenseError> {
        let body = serde_json::json!({
            "key": key,
            "organization_id": self.config.environment.organization_id,
            "label": label,
            "meta": { "machine": self.machine, "plugin_version": env!("CARGO_PKG_VERSION") },
        });
        polar::post_json(client, &self.url(polar::ACTIVATE), &body)
            .await
            .map_err(|e| self.network_error(e))
    }

    fn explain_refusal(&self, reply: &Reply, had_previous_record: bool) -> LicenseError {
        let detail = polar::detail_text(&reply.body);
        self.log(&format!("activation refused: {} {detail}", reply.status));
        match reply.status {
            _ if polar::is_expired(reply) => self.err(ErrorKind::Expired, msg::EXPIRED),
            // No Worker answer, but this computer's own record shows this
            // key was revoked: the best available explanation.
            403 if had_previous_record => self.err(ErrorKind::Deactivated, msg::DEACTIVATED),
            403 if detail.to_lowercase().contains("limit") => {
                self.err(ErrorKind::InUseElsewhere, msg::IN_USE_ELSEWHERE)
            }
            403 => self.err(ErrorKind::Deactivated, msg::NO_LONGER_ACTIVE),
            404 => {
                let mut text = msg::NOT_RECOGNIZED.to_string();
                if cfg!(debug_assertions) {
                    text.push_str(&format!(
                        " (Test build: using {} Polar.)",
                        self.config.environment.name
                    ));
                }
                self.err(ErrorKind::NotRecognized, &text)
            }
            _ => self.err(ErrorKind::Unexpected, msg::UNEXPECTED),
        }
    }

    fn network_error(&self, e: reqwest::Error) -> LicenseError {
        self.log(&format!("network error: {e}"));
        if e.is_timeout() {
            self.err(ErrorKind::Network, msg::TIMEOUT)
        } else {
            self.err(ErrorKind::Network, msg::NETWORK)
        }
    }

    // ── Validate / launch check ─────────────────────────────────────────

    /// Valid · Gone (Polar says so) · Err(_) no clear answer.
    async fn validate(&self, rec: &StoredLicense) -> Result<Validity, String> {
        let client = polar::client(self.config.timeout).map_err(|e| e.message)?;
        let body = serde_json::json!({
            "key": rec.key,
            "organization_id": rec.organization_id,
            "activation_id": rec.activation_id,
            "benefit_id": rec.benefit_id,
        });
        let reply = polar::post_json(&client, &self.url(polar::VALIDATE), &body)
            .await
            .map_err(|e| {
                self.log(&format!("validate network error: {e}"));
                "offline".to_string()
            })?;
        match reply.status {
            200 => Ok(Validity::Valid(polar::expiry_in(&reply.body))),
            _ if polar::is_polar_not_found(&reply) => Ok(Validity::Gone {
                expired: polar::detail_text(&reply.body)
                    .to_lowercase()
                    .contains("expired"),
            }),
            other => Err(format!("Polar answered {other}")),
        }
    }

    /// Whether this launch should run [`Self::launch_check`]:
    /// licensed, and Polar hasn't confirmed it within `check_interval`. A clock
    /// that is now behind the last check also counts as due. A check that gets
    /// no clear answer doesn't count, so it is tried again next launch.
    pub fn check_due(&self) -> bool {
        let Some(saved) = self.load() else {
            return false;
        };
        let interval = self.config.check_interval.as_secs() as i64;
        match saved.checked_at {
            Some(at) => {
                let age = self.now() - at;
                age < 0 || age >= interval
            }
            None => true,
        }
    }

    /// The background check run at launch. Never blocks the app; only a
    /// genuine Polar "not found" changes anything (and only from the next
    /// launch on). A changed expiry date (e.g. the seller extended a trial)
    /// is saved.
    pub async fn launch_check(&self) -> LaunchCheck {
        let Some(saved) = self.load() else {
            return LaunchCheck {
                state: LaunchState::NotLicensed,
                message: msg::CHECK_NOT_LICENSED.into(),
            };
        };
        // Only touch the record we checked, not one written since.
        let same = |s: &StoredLicense| s.activation_id == saved.activation_id;
        match self.validate(&saved).await {
            Ok(Validity::Valid(expiry)) => {
                if let Some(mut current) = self.load().filter(same) {
                    if let ExpiryInReply::Reported(date) = expiry {
                        if date != current.expires_at {
                            current.expires_at = date;
                            self.log("launch check: expiry date updated from Polar");
                        }
                    }
                    current.checked_at = Some(self.now());
                    let _ = self.save(&current);
                }
                let status = self.status();
                let message = match (status.kind, status.trial_days_left) {
                    (Some(LicenseKind::Trial), Some(days)) => msg::check_trial_confirmed(days),
                    _ => msg::CHECK_CONFIRMED.into(),
                };
                LaunchCheck {
                    state: LaunchState::Confirmed,
                    message,
                }
            }
            Ok(Validity::Gone { expired }) => {
                // Polar's reason, or the saved date (the clock may be off,
                // so either is enough).
                let end = self.expiry_of(&saved);
                let trial_over = self.kind_of(&saved.benefit_id) == Some(LicenseKind::Trial)
                    && (expired || end.is_some_and(|end| end <= self.now()));
                if let Some(mut current) = self.load().filter(same) {
                    current.revoked = true;
                    // Polar says the trial expired but the saved date is
                    // later (dates changed, or this clock is behind): pull it
                    // in, so the next launch says "trial ended", not
                    // "deactivated".
                    if trial_over && !end.is_some_and(|end| end <= self.now()) {
                        current.expires_at = Some(datetime::format_rfc3339(self.now()));
                    }
                    let _ = self.save(&current);
                }
                self.log("launch check: activation no longer valid; gate appears next launch");
                let text = if trial_over {
                    msg::CHECK_TRIAL_ENDED
                } else {
                    msg::CHECK_DEACTIVATED
                };
                LaunchCheck {
                    state: LaunchState::Deactivated,
                    message: msg::with_support(text, self.support()),
                }
            }
            Err(why) => {
                self.log(&format!("launch check inconclusive: {why}"));
                LaunchCheck {
                    state: LaunchState::Offline,
                    message: msg::CHECK_OFFLINE.into(),
                }
            }
        }
    }

    // ── Release ─────────────────────────────────────────────────────────

    /// "Release this machine": frees this computer's slot on Polar, then
    /// deletes the local file. The file is deleted only after Polar
    /// confirms, so a failed call never strands the slot.
    pub async fn release(&self) -> Result<(), LicenseError> {
        let saved = self.load().ok_or_else(|| {
            LicenseError::new(ErrorKind::NothingToRelease, msg::NOTHING_TO_RELEASE)
        })?;
        let client = polar::client(self.config.timeout)?;
        self.deactivate_remote(&client, &saved.key, &saved.activation_id)
            .await?;
        fs::remove_file(self.license_path()).map_err(|e| {
            self.log(&format!(
                "released on Polar, but couldn't delete the license file: {e}"
            ));
            self.err(ErrorKind::Storage, msg::STORAGE)
        })?;
        self.log("released");
        Ok(())
    }

    async fn deactivate_remote(
        &self,
        client: &reqwest::Client,
        key: &str,
        activation_id: &str,
    ) -> Result<(), LicenseError> {
        let body = serde_json::json!({
            "key": key,
            "organization_id": self.config.environment.organization_id,
            "activation_id": activation_id,
        });
        let reply = polar::post_json(client, &self.url(polar::DEACTIVATE), &body)
            .await
            .map_err(|e| self.network_error(e))?;
        match reply.status {
            204 => Ok(()),
            // Already gone (e.g. released from the dashboard): that's the goal.
            _ if polar::is_polar_not_found(&reply) => Ok(()),
            other => {
                self.log(&format!(
                    "release refused: {other} {}",
                    polar::detail_text(&reply.body)
                ));
                Err(self.err(ErrorKind::Unexpected, msg::RELEASE_FAILED))
            }
        }
    }

    // ── Reclaim ─────────────────────────────────────────────────────────

    fn reclaim_base(&self) -> Option<String> {
        let url = self.config.reclaim_url.as_deref()?.trim();
        (!url.is_empty() && !url.to_ascii_uppercase().starts_with("PASTE"))
            .then(|| url.trim_end_matches('/').to_string())
    }

    async fn reclaim(&self, client: &reqwest::Client, key: &str) -> Reclaim {
        let Some(base) = self.reclaim_base() else {
            self.log("reclaim: off (no reclaim_url configured)");
            return Reclaim::Nothing;
        };
        let body = serde_json::json!({ "key": key, "machine": self.machine });
        let Ok(reply) = polar::post_json(client, &format!("{base}/api/reclaim"), &body).await
        else {
            self.log("reclaim: Worker unreachable");
            return Reclaim::Nothing;
        };
        self.log(&format!("reclaim: {}", reply.body));
        let state = serde_json::from_str::<serde_json::Value>(&reply.body)
            .ok()
            .and_then(|v| v.get("state").and_then(|s| s.as_str()).map(str::to_string));
        match state.as_deref() {
            Some("reclaimed") => Reclaim::Released,
            Some("inactive") => Reclaim::KeyInactive,
            _ => Reclaim::Nothing,
        }
    }
}
