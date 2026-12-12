//! The background check runs only when it is due (`Builder::check_every_days`).

mod common;

use common::{run, temp_dir, FakePolar, Status, BENEFIT, DAY, ORG, T0};
use std::time::Duration;
use tauri_plugin_polar_license::{Config, Environment, LaunchState, Licensing};

const MAC: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

/// "A launch" of the app at a given time, checking at most every 30 days.
fn launch(base: &str, dir: &std::path::Path, now: i64) -> Licensing {
    let mut config = Config::new(Environment::custom("sandbox", base, ORG, BENEFIT));
    config.check_interval = Duration::from_secs(30 * DAY as u64);
    Licensing::new(config, dir)
        .with_machine_fingerprint(MAC)
        .with_clock(now)
}

#[test]
fn checks_only_once_every_thirty_days() {
    let polar = FakePolar::start();
    polar.issue("KEY-SPARING-AAAAAA", BENEFIT, 1);
    let dir = temp_dir("sparing");
    let first = launch(&polar.base, &dir, T0);
    assert!(!first.check_due(), "nothing to check before activating");
    run(first.activate("KEY-SPARING-AAAAAA")).unwrap();

    assert!(!launch(&polar.base, &dir, T0 + DAY).check_due());
    assert!(!launch(&polar.base, &dir, T0 + 29 * DAY).check_due());
    let due = launch(&polar.base, &dir, T0 + 30 * DAY);
    assert!(due.check_due());
    assert_eq!(run(due.launch_check()).state, LaunchState::Confirmed);
    assert!(!launch(&polar.base, &dir, T0 + 59 * DAY).check_due(), "the clock restarts");
    assert!(launch(&polar.base, &dir, T0 + 60 * DAY).check_due());
    assert!(launch(&polar.base, &dir, T0 - DAY).check_due(), "clock set back");
}

#[test]
fn offline_changes_nothing_and_tries_again() {
    let polar = FakePolar::start();
    polar.issue("KEY-OFFLINE-AAAAAA", BENEFIT, 1);
    let dir = temp_dir("sparing-offline");
    run(launch(&polar.base, &dir, T0).activate("KEY-OFFLINE-AAAAAA")).unwrap();

    let offline = launch("http://127.0.0.1:9", &dir, T0 + 31 * DAY);
    assert_eq!(run(offline.launch_check()).state, LaunchState::Offline);
    assert!(offline.status().licensed, "still works with no connection");
    assert!(offline.check_due(), "an unanswered check doesn't count");
}

#[test]
fn a_revoked_key_is_noticed_at_the_next_due_check() {
    let polar = FakePolar::start();
    polar.issue("KEY-REVOKE-AAAAAA", BENEFIT, 1);
    let dir = temp_dir("sparing-revoke");
    run(launch(&polar.base, &dir, T0).activate("KEY-REVOKE-AAAAAA")).unwrap();
    polar.set_status("KEY-REVOKE-AAAAAA", Status::Revoked);

    assert!(!launch(&polar.base, &dir, T0 + DAY).check_due());
    let due = launch(&polar.base, &dir, T0 + 30 * DAY);
    assert_eq!(run(due.launch_check()).state, LaunchState::Deactivated);
    assert!(!launch(&polar.base, &dir, T0 + 31 * DAY).status().licensed);
}
