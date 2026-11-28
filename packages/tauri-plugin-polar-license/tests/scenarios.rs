//! Customer scenarios end to end, against the fake Polar in `common/`.
//! Each test is one story; the names say what the customer does.

mod common;

use common::{
    iso, run, temp_dir, FakePolar, Status, BENEFIT, DAY, OTHER_BENEFIT, T0, TRIAL_BENEFIT,
};
use tauri_plugin_polar_license::{
    Config, Environment, ErrorKind, LaunchState, LicenseKind, Licensing,
};

const MAC: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const LAPTOP: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

#[test]
fn buys_and_activates() {
    let polar = FakePolar::start();
    polar.issue("KEY-ONE-AAAAAA", BENEFIT, 1);
    let mac = polar.computer(&temp_dir("buys"), MAC, true);

    assert!(!mac.status().licensed, "fresh install shows the gate");
    let status = run(mac.activate("  KEY-ONE-AAAAAA \n")).expect("activates (whitespace trimmed)");
    assert!(status.licensed);
    assert_eq!(status.display_key.as_deref(), Some("****-AAAAAA"));
    assert_eq!(status.environment, "sandbox");
    assert_eq!(polar.activation_count("KEY-ONE-AAAAAA"), 1);
    assert!(
        mac.status().licensed,
        "next launch: licensed from the file alone"
    );
}

#[test]
fn launch_check_confirms_offline_and_ignores_stray_404s() {
    let polar = FakePolar::start();
    polar.issue("KEY-CHECK-AAAAAA", BENEFIT, 1);
    let dir = temp_dir("check");
    let mac = polar.computer(&dir, MAC, false);
    run(mac.activate("KEY-CHECK-AAAAAA")).unwrap();

    assert_eq!(run(mac.launch_check()).state, LaunchState::Confirmed);

    // Offline: nothing listening.
    let mut offline = Config::new(Environment::custom(
        "sandbox",
        "http://127.0.0.1:9",
        common::ORG,
        BENEFIT,
    ));
    offline.log_to_stderr = false;
    let offline = Licensing::new(offline, &dir).with_machine_fingerprint(MAC);
    assert_eq!(run(offline.launch_check()).state, LaunchState::Offline);
    assert!(offline.status().licensed, "offline never removes a license");

    // A 404 that isn't from Polar (proxy / captive portal).
    let mut stray = Config::new(Environment::custom(
        "sandbox",
        format!("{}/not-polar", polar.base),
        common::ORG,
        BENEFIT,
    ));
    stray.log_to_stderr = false;
    let stray = Licensing::new(stray, &dir).with_machine_fingerprint(MAC);
    assert_eq!(run(stray.launch_check()).state, LaunchState::Offline);
    assert!(
        stray.status().licensed,
        "a stray 404 never removes a license"
    );
}

#[test]
fn typo_and_empty_key() {
    let polar = FakePolar::start();
    let mac = polar.computer(&temp_dir("typo"), MAC, true);
    let e = run(mac.activate("NOPE")).unwrap_err();
    assert_eq!(e.kind, ErrorKind::NotRecognized);
    assert!(e.message.starts_with("That license key wasn't recognized."));
    assert!(e
        .message
        .ends_with("Need help? Contact support@example.com."));
    assert_eq!(
        run(mac.activate("   ")).unwrap_err().kind,
        ErrorKind::EmptyKey
    );
}

#[test]
fn key_for_another_product_is_refused_and_slot_returned() {
    let polar = FakePolar::start();
    polar.issue("KEY-OTHER-APP111", OTHER_BENEFIT, 1);
    let mac = polar.computer(&temp_dir("other"), MAC, true);
    let e = run(mac.activate("KEY-OTHER-APP111")).unwrap_err();
    assert_eq!(e.kind, ErrorKind::WrongProduct);
    assert_eq!(
        polar.activation_count("KEY-OTHER-APP111"),
        0,
        "slot handed back"
    );
    assert!(!mac.status().licensed);
}

#[test]
fn not_configured_is_reported() {
    let mut config = Config::new(Environment::production("PASTE-ORG", "PASTE-BENEFIT"));
    config.log_to_stderr = false;
    let app = Licensing::new(config, temp_dir("unconfigured"));
    assert!(!app.status().configured);
    assert_eq!(
        run(app.activate("ANY")).unwrap_err().kind,
        ErrorKind::NotConfigured
    );
}

#[test]
fn second_computer_is_refused_and_first_stays_licensed() {
    let polar = FakePolar::start();
    polar.issue("KEY-SHARE-AAAAAA", BENEFIT, 1);
    let mac = polar.computer(&temp_dir("share-mac"), MAC, true);
    let laptop = polar.computer(&temp_dir("share-laptop"), LAPTOP, true);
    run(mac.activate("KEY-SHARE-AAAAAA")).unwrap();

    let e = run(laptop.activate("KEY-SHARE-AAAAAA")).unwrap_err();
    assert_eq!(
        e.kind,
        ErrorKind::InUseElsewhere,
        "reclaim must not take another computer's slot"
    );
    assert!(mac.status().licensed);
    assert_eq!(polar.activation_count("KEY-SHARE-AAAAAA"), 1);
}

#[test]
fn copied_license_file_does_not_work_on_another_computer() {
    let polar = FakePolar::start();
    polar.issue("KEY-COPY-AAAAAA", BENEFIT, 1);
    let dir = temp_dir("copy");
    run(polar.computer(&dir, MAC, true).activate("KEY-COPY-AAAAAA")).unwrap();
    assert!(!polar.computer(&dir, LAPTOP, true).status().licensed);
}

#[test]
fn moves_to_a_new_computer_with_release() {
    let polar = FakePolar::start();
    polar.issue("KEY-MOVE-AAAAAA", BENEFIT, 1);
    let mac = polar.computer(&temp_dir("move-mac"), MAC, true);
    let laptop = polar.computer(&temp_dir("move-laptop"), LAPTOP, true);
    run(mac.activate("KEY-MOVE-AAAAAA")).unwrap();

    run(mac.release()).expect("release");
    assert!(!mac.status().licensed);
    assert_eq!(polar.activation_count("KEY-MOVE-AAAAAA"), 0);
    assert!(run(laptop.activate("KEY-MOVE-AAAAAA")).unwrap().licensed);
    assert_eq!(
        run(mac.release()).unwrap_err().kind,
        ErrorKind::NothingToRelease
    );
}

#[test]
fn lost_license_file_is_recovered_by_reclaim() {
    let polar = FakePolar::start();
    polar.issue("KEY-LOST-AAAAAA", BENEFIT, 1);
    let dir = temp_dir("lost");
    let mac = polar.computer(&dir, MAC, true);
    run(mac.activate("KEY-LOST-AAAAAA")).unwrap();

    std::fs::remove_file(mac.license_path()).unwrap(); // app data wiped
    assert!(!mac.status().licensed);
    assert!(
        run(mac.activate("KEY-LOST-AAAAAA"))
            .expect("reclaimed")
            .licensed
    );
    assert_eq!(
        polar.activation_count("KEY-LOST-AAAAAA"),
        1,
        "old released, new made"
    );
}

#[test]
fn lost_license_file_without_worker_needs_a_manual_release() {
    let polar = FakePolar::start();
    polar.issue("KEY-NOWORKER-AA", BENEFIT, 1);
    let mac = polar.computer(&temp_dir("noworker"), MAC, false);
    run(mac.activate("KEY-NOWORKER-AA")).unwrap();
    std::fs::remove_file(mac.license_path()).unwrap();
    assert_eq!(
        run(mac.activate("KEY-NOWORKER-AA")).unwrap_err().kind,
        ErrorKind::InUseElsewhere
    );
}

#[test]
fn disabled_then_re_enabled_key_works_again() {
    let polar = FakePolar::start();
    polar.issue("KEY-DISABLE-AAAA", BENEFIT, 1);
    let mac = polar.computer(&temp_dir("disable"), MAC, true);
    run(mac.activate("KEY-DISABLE-AAAA")).unwrap();

    polar.set_status("KEY-DISABLE-AAAA", Status::Disabled);
    assert_eq!(run(mac.launch_check()).state, LaunchState::Deactivated);
    assert!(!mac.status().licensed, "gate at next launch");
    assert_eq!(
        run(mac.activate("KEY-DISABLE-AAAA")).unwrap_err().kind,
        ErrorKind::Deactivated
    );

    polar.set_status("KEY-DISABLE-AAAA", Status::Granted);
    assert!(
        run(mac.activate("KEY-DISABLE-AAAA"))
            .expect("works again")
            .licensed
    );
    assert_eq!(
        polar.activation_count("KEY-DISABLE-AAAA"),
        1,
        "reused its own activation"
    );
}

#[test]
fn revoked_key_stays_dead_even_after_enable_or_rotate() {
    let polar = FakePolar::start();
    polar.issue("KEY-REVOKE-AAAA", BENEFIT, 1);
    let mac = polar.computer(&temp_dir("revoke"), MAC, true);
    run(mac.activate("KEY-REVOKE-AAAA")).unwrap();

    polar.set_status("KEY-REVOKE-AAAA", Status::Revoked);
    let check = run(mac.launch_check());
    assert_eq!(check.state, LaunchState::Deactivated);
    assert!(!mac.status().licensed);
    assert_eq!(
        run(mac.activate("KEY-REVOKE-AAAA")).unwrap_err().kind,
        ErrorKind::Deactivated
    );

    polar.set_status("KEY-REVOKE-AAAA", Status::Granted); // has no effect on a revoked key
    assert_eq!(
        run(mac.activate("KEY-REVOKE-AAAA")).unwrap_err().kind,
        ErrorKind::Deactivated
    );

    polar.rotate("KEY-REVOKE-AAAA", "KEY-ROTATED-BBBB");
    let e = run(mac.activate("KEY-ROTATED-BBBB")).unwrap_err();
    assert_eq!(
        e.kind,
        ErrorKind::Deactivated,
        "rotating doesn't revive: {}",
        e.message
    );
}

#[test]
fn rotated_key_on_a_lost_file_computer_is_reclaimed() {
    let polar = FakePolar::start();
    polar.issue("KEY-ROT-AAAAAA", BENEFIT, 1);
    let mac = polar.computer(&temp_dir("rotate"), MAC, true);
    run(mac.activate("KEY-ROT-AAAAAA")).unwrap();
    std::fs::remove_file(mac.license_path()).unwrap();
    polar.rotate("KEY-ROT-AAAAAA", "KEY-ROT-NEWNEW");
    assert!(
        run(mac.activate("KEY-ROT-NEWNEW"))
            .expect("same computer, new string")
            .licensed
    );
    assert_eq!(polar.activation_count("KEY-ROT-NEWNEW"), 1);
}

#[test]
fn activation_limit_above_one() {
    let polar = FakePolar::start();
    polar.issue("KEY-THREE-AAAAA", BENEFIT, 3);
    for (i, m) in ["1".repeat(64), "2".repeat(64), "3".repeat(64)]
        .iter()
        .enumerate()
    {
        let c = polar.computer(&temp_dir(&format!("three-{i}")), m, true);
        assert!(run(c.activate("KEY-THREE-AAAAA")).unwrap().licensed);
    }
    let fourth = polar.computer(&temp_dir("three-4"), &"4".repeat(64), true);
    assert_eq!(
        run(fourth.activate("KEY-THREE-AAAAA")).unwrap_err().kind,
        ErrorKind::InUseElsewhere
    );
}

// ── Paid and trial keys ────────────────────────────────────────────────

#[test]
fn paid_key_reports_paid_with_no_expiry() {
    let polar = FakePolar::start();
    polar.issue("KEY-PAID-AAAAAA", BENEFIT, 1);
    let mac = polar.computer(&temp_dir("paid-kind"), MAC, true);
    let s = run(mac.activate("KEY-PAID-AAAAAA")).unwrap();
    assert_eq!(s.kind, Some(LicenseKind::Paid));
    assert_eq!(s.expires_at, None);
    assert_eq!(s.trial_days_left, None);
    assert!(!s.trial_ended);
    assert_eq!(run(mac.launch_check()).message, "License confirmed.");
}

#[test]
fn trial_key_activates_and_counts_down() {
    let polar = FakePolar::start();
    polar.issue_expiring("KEY-TRIAL-AAAAAA", TRIAL_BENEFIT, 1, Some(T0 + 14 * DAY));
    let dir = temp_dir("trial");
    let mac = polar.computer(&dir, MAC, true).with_clock(T0);

    let s = run(mac.activate("KEY-TRIAL-AAAAAA")).expect("trial key activates");
    assert!(s.licensed);
    assert_eq!(s.kind, Some(LicenseKind::Trial));
    assert_eq!(s.expires_at.as_deref(), Some(iso(T0 + 14 * DAY).as_str()));
    assert_eq!(s.trial_days_left, Some(14));
    let check = run(mac.launch_check());
    assert_eq!(check.state, LaunchState::Confirmed);
    assert_eq!(check.message, "Trial confirmed: 14 days left.");

    // Launch on day 10: still licensed, 4 days left.
    let day10 = polar.computer(&dir, MAC, true).with_clock(T0 + 10 * DAY);
    let s = day10.status();
    assert!(s.licensed && s.trial_days_left == Some(4), "{s:?}");
}

#[test]
fn trial_ends_at_the_next_launch_even_offline() {
    let polar = FakePolar::start();
    polar.issue_expiring("KEY-TRIAL-BBBBBB", TRIAL_BENEFIT, 1, Some(T0 + 14 * DAY));
    let dir = temp_dir("trial-offline");
    run(polar
        .computer(&dir, MAC, true)
        .with_clock(T0)
        .activate("KEY-TRIAL-BBBBBB"))
    .unwrap();

    // Day 15, no internet at all: the saved expiry date alone ends it.
    let mut offline = Config::new(
        Environment::custom("sandbox", "http://127.0.0.1:9", common::ORG, BENEFIT)
            .with_trial(TRIAL_BENEFIT),
    );
    offline.log_to_stderr = false;
    let day15 = Licensing::new(offline, &dir)
        .with_machine_fingerprint(MAC)
        .with_clock(T0 + 15 * DAY);
    let s = day15.status();
    assert!(!s.licensed, "gate at the launch after the trial ends");
    assert!(s.trial_ended, "gate can say the trial has ended");
    assert_eq!(s.kind, None);
    assert_eq!(run(day15.launch_check()).state, LaunchState::NotLicensed);
}

#[test]
fn trial_never_ends_mid_session() {
    let polar = FakePolar::start();
    polar.issue_expiring("KEY-TRIAL-CCCCCC", TRIAL_BENEFIT, 1, Some(T0 + DAY));
    let dir = temp_dir("trial-session");
    // The app launched an hour before the end and keeps running past it.
    let session = polar.computer(&dir, MAC, true).with_clock(T0 + DAY - 3600);
    run(session.activate("KEY-TRIAL-CCCCCC")).unwrap();
    polar.set_now(T0 + DAY + 60); // Polar's clock has passed the end
    assert!(session.status().licensed, "same session: still licensed");

    // The launch check of a launch that happened before the end, answered
    // after it: Polar says expired → marked, gate next launch.
    let c = run(session.launch_check());
    assert_eq!(c.state, LaunchState::Deactivated);
    assert!(
        c.message.starts_with("Your trial has ended."),
        "{}",
        c.message
    );

    let next = polar.computer(&dir, MAC, true).with_clock(T0 + DAY + 120);
    let s = next.status();
    assert!(!s.licensed && s.trial_ended);
}

#[test]
fn polar_expiring_a_trial_early_still_reads_as_trial_ended() {
    let polar = FakePolar::start();
    polar.issue_expiring("KEY-TRIAL-HHHHHH", TRIAL_BENEFIT, 1, Some(T0 + 14 * DAY));
    let dir = temp_dir("trial-early");
    let mac = polar.computer(&dir, MAC, true).with_clock(T0);
    run(mac.activate("KEY-TRIAL-HHHHHH")).unwrap();
    // The seller shortens the trial; the saved date is still 14 days out.
    polar.set_expiry("KEY-TRIAL-HHHHHH", Some(T0 - 1));
    let c = run(mac.launch_check());
    assert!(
        c.message.starts_with("Your trial has ended."),
        "{}",
        c.message
    );
    let next = polar.computer(&dir, MAC, true).with_clock(T0 + 60);
    let s = next.status();
    assert!(
        !s.licensed && s.trial_ended,
        "next launch: trial ended, not deactivated"
    );
}

#[test]
fn upgrading_from_trial_to_paid_releases_the_trial() {
    let polar = FakePolar::start();
    polar.issue_expiring("KEY-TRIAL-DDDDDD", TRIAL_BENEFIT, 1, Some(T0 + 14 * DAY));
    polar.issue("KEY-PAID-DDDDDD", BENEFIT, 1);
    let dir = temp_dir("upgrade");
    let mac = polar.computer(&dir, MAC, true).with_clock(T0);
    run(mac.activate("KEY-TRIAL-DDDDDD")).unwrap();

    // A typo while on the trial leaves the trial untouched.
    let e = run(mac.activate("NOPE")).unwrap_err();
    assert_eq!(e.kind, ErrorKind::NotRecognized);
    assert_eq!(mac.status().kind, Some(LicenseKind::Trial));

    let s = run(mac.activate("KEY-PAID-DDDDDD")).expect("upgrade");
    assert_eq!(s.kind, Some(LicenseKind::Paid));
    assert_eq!(s.trial_days_left, None);
    assert_eq!(
        polar.activation_count("KEY-TRIAL-DDDDDD"),
        0,
        "trial slot released"
    );
    assert_eq!(polar.activation_count("KEY-PAID-DDDDDD"), 1);

    // Paid now: entering the trial key again changes nothing.
    let s = run(mac.activate("KEY-TRIAL-DDDDDD")).unwrap();
    assert_eq!(s.kind, Some(LicenseKind::Paid));
    assert_eq!(polar.activation_count("KEY-TRIAL-DDDDDD"), 0);

    // A paid computer keeps working offline long after any trial date.
    let later = polar.computer(&dir, MAC, true).with_clock(T0 + 400 * DAY);
    assert!(later.status().licensed);
}

#[test]
fn after_the_trial_ends_a_paid_key_unlocks_again() {
    let polar = FakePolar::start();
    polar.issue_expiring("KEY-TRIAL-EEEEEE", TRIAL_BENEFIT, 1, Some(T0 + 14 * DAY));
    polar.issue("KEY-PAID-EEEEEE", BENEFIT, 1);
    let dir = temp_dir("after-trial");
    run(polar
        .computer(&dir, MAC, true)
        .with_clock(T0)
        .activate("KEY-TRIAL-EEEEEE"))
    .unwrap();
    polar.set_now(T0 + 15 * DAY);
    let day15 = polar.computer(&dir, MAC, true).with_clock(T0 + 15 * DAY);
    assert!(day15.status().trial_ended);

    // Re-entering the ended trial key: Polar refuses it as expired.
    let e = run(day15.activate("KEY-TRIAL-EEEEEE")).unwrap_err();
    assert_eq!(e.kind, ErrorKind::Expired);
    assert!(
        e.message.starts_with("This license key has expired."),
        "{}",
        e.message
    );

    let s = run(day15.activate("KEY-PAID-EEEEEE")).expect("paid key after trial");
    assert!(s.licensed && s.kind == Some(LicenseKind::Paid) && !s.trial_ended);
}

#[test]
fn seller_extends_a_trial() {
    let polar = FakePolar::start();
    polar.issue_expiring("KEY-TRIAL-FFFFFF", TRIAL_BENEFIT, 1, Some(T0 + 14 * DAY));
    let dir = temp_dir("extend");
    let mac = polar.computer(&dir, MAC, true).with_clock(T0);
    run(mac.activate("KEY-TRIAL-FFFFFF")).unwrap();

    // Extended while the app is licensed: the launch check saves the new date.
    polar.set_expiry("KEY-TRIAL-FFFFFF", Some(T0 + 30 * DAY));
    assert_eq!(
        run(mac.launch_check()).message,
        "Trial confirmed: 30 days left."
    );
    let day20 = polar.computer(&dir, MAC, true).with_clock(T0 + 20 * DAY);
    assert_eq!(day20.status().trial_days_left, Some(10));

    // Ended, then extended again: re-entering the key reuses the activation.
    polar.set_now(T0 + 31 * DAY);
    let day31 = polar.computer(&dir, MAC, true).with_clock(T0 + 31 * DAY);
    assert!(day31.status().trial_ended);
    polar.set_expiry("KEY-TRIAL-FFFFFF", Some(T0 + 40 * DAY));
    let s = run(day31.activate("KEY-TRIAL-FFFFFF")).expect("extended trial works again");
    assert!(s.licensed && s.trial_days_left == Some(9));
    assert_eq!(
        polar.activation_count("KEY-TRIAL-FFFFFF"),
        1,
        "same slot reused"
    );
}

#[test]
fn trial_keys_are_refused_when_no_trial_benefit_is_configured() {
    let polar = FakePolar::start();
    polar.issue_expiring("KEY-TRIAL-GGGGGG", TRIAL_BENEFIT, 1, Some(T0 + 14 * DAY));
    let mut config = Config::new(Environment::custom(
        "sandbox",
        &polar.base,
        common::ORG,
        BENEFIT,
    ));
    config.log_to_stderr = false;
    let mac = Licensing::new(config, temp_dir("no-trial")).with_machine_fingerprint(MAC);
    let e = run(mac.activate("KEY-TRIAL-GGGGGG")).unwrap_err();
    assert_eq!(e.kind, ErrorKind::WrongProduct);
    assert_eq!(
        polar.activation_count("KEY-TRIAL-GGGGGG"),
        0,
        "slot returned"
    );
}

#[test]
fn old_license_files_still_load_as_paid() {
    let polar = FakePolar::start();
    let dir = temp_dir("old-file");
    let mac = polar.computer(&dir, MAC, true);
    // A license.json written by the plugin before trials existed.
    let old = serde_json::json!({
        "version": 1, "environment": "sandbox", "organization_id": common::ORG,
        "benefit_id": BENEFIT, "key": "KEY-OLD-AAAAAA", "display_key": "****-AAAAAA",
        "activation_id": "act-old", "label": "Mac", "machine": MAC,
        "activated_at": "2026-11-01T00:00:00Z", "revoked": false
    });
    std::fs::write(mac.license_path(), old.to_string()).unwrap();
    let s = mac.status();
    assert!(s.licensed);
    assert_eq!(s.kind, Some(LicenseKind::Paid));
}
