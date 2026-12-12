# Contributing

Thanks for helping. Bug reports, docs fixes and PRs are all welcome.

## Before opening a PR

```bash
cargo fmt --all
cargo clippy --all-targets -- -D warnings
cargo test
npm install && npm run build      # TypeScript bindings
npm test --prefix ../../workers/reclaim   # reclaim Worker (repo root: workers/reclaim)
```

## Ground rules

- **Never block a licensed launch.** Anything network-related at launch must run in the background and only act on a *definitive* Polar answer.
- **Customer messages** live in `src/messages.rs`. Keep them plain, accurate, and limited to things that exist in the app. Polar's raw text goes to the log, never to customers.
- **Compatibility:** the license file format (`FILE_VERSION`) and the machine fingerprint format are frozen. Changing either would orphan existing customers' activations; it needs a migration and a major version.
- **Behavior claims about Polar** in docs must be tagged **[Docs]** (with a link) or **[Tested]** (observed against real Polar).
- New behavior needs a scenario in `tests/scenarios.rs`. If it depends on how Polar behaves, model that in the fake (`tests/common/mod.rs`) and say where the behavior comes from.

## Reporting bugs

Please include: OS, Tauri version, plugin version, the `[polar-license]`
log lines (remove full keys), and what the customer saw.

## Releasing to crates.io

Releases are published by GitHub Actions with crates.io **Trusted Publishing**:
crates.io trusts the workflow `.github/workflows/release-tauri-plugin.yml` in
`schwwaaa/floe`, so no crates.io token is stored anywhere.

1. Set the new version in `Cargo.toml` and move the `[Unreleased]` notes in
   `CHANGELOG.md` under it. Commit and push.
2. In the regular Mac Terminal, from the repo, tag that commit and push the tag:
   ```
   git tag tauri-plugin-polar-license-v0.1.1
   git push origin tauri-plugin-polar-license-v0.1.1
   ```
3. The workflow checks the tag matches `Cargo.toml`, runs the tests and a dry
   run, then publishes. Watch it under the repo's **Actions** tab.

One-time setup (already done once it's published): the first version was
published by hand with `cargo publish`; then, on crates.io, the crate's
**Settings → Trusted Publishing** got a GitHub publisher with owner `schwwaaa`,
repository `floe`, workflow `release-tauri-plugin.yml`, environment `crates-io`.
