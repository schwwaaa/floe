# Testing

## The automated suite

```bash
cargo test                # Rust: unit tests + customer scenarios
npm test --prefix ../../workers/reclaim  # reclaim Worker
npm run build             # TypeScript bindings compile
```

No network or Polar account is needed. The Rust tests start a **fake Polar**
in-process (`tests/common/mod.rs`) that reproduces what real Polar did in
production testing:

| Behavior | Source |
|---|---|
| activations count toward the limit until released | Polar docs |
| `validate` answers 404 `ResourceNotFound` for revoked, disabled or expired keys and for released activations | Polar docs |
| **revoke is permanent**: "enable" afterwards changes nothing; its activations stay counted but never validate again | production testing |
| **disable is reversible**: re-enable and the key and its activations work again | production testing |
| **rotate** changes the key string; status and activations stay | Polar docs + production testing |
| **expired** keys: activate → 403 "License key has expired." (checked before the limit), validate → 404 | Polar's server code |
| unknown paths return an HTML 404, like a proxy or captive portal | to test that only genuine Polar 404s remove a license |

It also implements the reclaim Worker's logic, so reclaim is tested end to end.

### Scenarios covered (`tests/scenarios.rs`)

| Test | Story |
|---|---|
| `buys_and_activates` | purchase → activate → licensed from the file alone |
| `launch_check_confirms_offline_and_ignores_stray_404s` | confirmed online; offline and non-Polar 404s change nothing |
| `typo_and_empty_key` | clear messages, support line appended |
| `key_for_another_product_is_refused_and_slot_returned` | cross-product protection; slot handed back |
| `not_configured_is_reported` | placeholder IDs detected |
| `second_computer_is_refused_and_first_stays_licensed` | limit enforced; reclaim never takes another computer's slot |
| `copied_license_file_does_not_work_on_another_computer` | fingerprint binding |
| `moves_to_a_new_computer_with_release` | release → activate elsewhere |
| `lost_license_file_is_recovered_by_reclaim` | wipe → same computer gets back in, still 1 activation |
| `lost_license_file_without_worker_needs_a_manual_release` | the case the Worker exists for |
| `disabled_then_re_enabled_key_works_again` | gate after disable; reuses its own activation after re-enable |
| `revoked_key_stays_dead_even_after_enable_or_rotate` | revoke is final |
| `rotated_key_on_a_lost_file_computer_is_reclaimed` | new key string, same computer |
| `activation_limit_above_one` | limit of 3 enforced |
| `paid_key_reports_paid_with_no_expiry` | `kind: paid`, no end date |
| `trial_key_activates_and_counts_down` | `kind: trial`, 14 days left; 4 days left at a day-10 launch |
| `trial_ends_at_the_next_launch_even_offline` | day-15 launch with no network: gate, `trialEnded` |
| `trial_never_ends_mid_session` | a session started before the end keeps running; next launch: trial ended |
| `polar_expiring_a_trial_early_still_reads_as_trial_ended` | seller shortens it: next launch says "trial ended", not "deactivated" |
| `upgrading_from_trial_to_paid_releases_the_trial` | typo keeps the trial; paid key replaces it; trial slot released |
| `after_the_trial_ends_a_paid_key_unlocks_again` | ended trial key → `expired`; paid key works |
| `seller_extends_a_trial` | new date saved by the launch check; ended computer reuses its activation |
| `trial_keys_are_refused_when_no_trial_benefit_is_configured` | trials off → `wrongProduct`, slot returned |
| `old_license_files_still_load_as_paid` | files saved before trials existed |

## Testing your app against a local fake Polar

To see it first on a ready-made app, run [`examples/minimal`](../examples/minimal)
(`cargo run --features polar-mock`, with `tools/mock-polar.py` running).

Debug builds honor `POLAR_LICENSE_API_BASE_OVERRIDE`:

```bash
POLAR_LICENSE_API_BASE_OVERRIDE=http://127.0.0.1:8787 npm run tauri dev
```

Release builds ignore it, so a shipped app can't be redirected.

## Testing with real Polar

**Sandbox** (free, test card):
1. Build with `.use_sandbox(true)`. Dev builds show "Test build — using the Polar sandbox." on the gate.
2. Buy with `4242 4242 4242 4242`. Get the key from your seller dashboard, or by email only if you bought with the organization **owner's** address ([C2](caveats.md#c2-sandbox-emails-only-reach-organization-members)).

**Production** (no charge): a free product with the same benefit, or a 100% discount code ([Polar setup §8](polar-setup.md#8-issuing-keys-without-a-normal-purchase)).

**One key covers every scenario:**
1. Activate.
2. Release in the panel, then activate again.
3. Disable it in Polar: at the next launch the panel says deactivated, and the launch after that shows the gate.
4. Re-enable it: the key activates again.
5. Revoke only at the very end, because a revoke is permanent.

## CI

`.github/workflows/ci.yml` runs formatting, Clippy (warnings are errors),
the tests and the docs build on **macOS, Windows and Linux**, plus the Worker
tests and the TypeScript build.
