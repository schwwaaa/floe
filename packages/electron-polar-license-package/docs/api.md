# API

Three layers. Most apps only use the first two.

1. **Main process:** `setupPolarLicense()`
2. **Page:** `window.polarLicense` (and optionally the drop-in UI, see [frontend.md](frontend.md))
3. **No Electron at all:** `createLicensing()` from `electron-polar-license-package/core`

---

## setupPolarLicense(options)

Call it once, at the top of your main file, **before** `app.whenReady()`.

```js
const { setupPolarLicense, production, sandbox } = require("electron-polar-license-package");

const license = setupPolarLicense({
  production: production("PROD-ORG-ID", "PROD-BENEFIT-ID"),
  sandbox: sandbox("SANDBOX-ORG-ID", "SANDBOX-BENEFIT-ID"),
  supportContact: "support@example.com",
  reclaimUrl: "https://polar-license.you.workers.dev",
  onLicensed: async (status) => { await startEngine(); },
});
```

| Option | Default | Meaning |
|---|---|---|
| `production` | required | `production(organizationId, benefitId, extra?)`. `extra.trialBenefitId`: optional trial benefit ([trials.md](trials.md)) |
| `sandbox` | required | `sandbox(organizationId, benefitId, extra?)`, same `extra` |
| `useSandbox` | — | `true` / `false` forces the world for this run. Leave it out to use the rule in [Which Polar](#which-polar). |
| `reclaimUrl` | none | Your reclaim Worker. A `reclaimUrl` passed in `extra` of `production()`/`sandbox()` wins, so each world can use its own Worker. `""` or a `PASTE…` value turns reclaim off. |
| `supportContact` | none | Appended to customer messages: "Need help? Contact …" |
| `onLicensed(status)` | none | Starts what needs a license. Runs **once**: at launch when licensed (no network), or after a successful `activate()` (which waits for it before resolving). May be async. |
| `licenseDir` | `app.getPath("userData")` | Folder for the license file |
| `fileName` | `"license.json"` | |
| `allow(webContents)` | main frames only | Which pages may call the license commands |
| `registerPreload` | `true` | `false` if you'd rather expose your own bridge (see [Without the package preload](#without-the-package-preload)) |
| `session` | `session.defaultSession` | Session to register the preload on |

`production()` / `sandbox()` fill in the API address
(`https://api.polar.sh` / `https://sandbox-api.polar.sh`) and `name`.

### Return value

| | |
|---|---|
| `ready` | Promise of the launch status, once the app is ready and the file was read |
| `environment` | `{ name, apiBase, organizationId, benefitId, trialBenefitId?, … }` in use |
| `status()` | This session's status (see the session status in [how-it-works.md](how-it-works.md#the-session-status)) |
| `isLicensed()` | `status().licensed` |
| `launchCheck()` | `{ state, message }` |
| `activate(key)` / `release()` | Same as the page calls, from the main process |
| `licensing` | The underlying `createLicensing()` object |

### Which Polar

| Run | Polar |
|---|---|
| `useSandbox: true` / `false` | sandbox / production |
| Dev run (`!app.isPackaged`) | sandbox; production with `POLAR_ENV=production` |
| Packaged | production; `POLAR_ENV` is **ignored** |

Packaged sandbox builds (to test the real `.app` before going live): read a
flag that you write at build time into a file inside `app.asar`, and pass it
as `useSandbox`. The example apps do this with `electron/build-flags.json`,
written by `npm run build:sandbox`.

---

## window.polarLicense

Available in every page of the session (sandboxed or not) once
`setupPolarLicense()` has run.

| Call | Returns | Network |
|---|---|---|
| `getStatus()` | `LicenseStatus` | no |
| `activate(key)` | `LicenseStatus`; throws `{ kind, message }`. On a trial, a different key upgrades in place | yes |
| `release()` | nothing; throws `{ kind, message }` | yes |
| `getLaunchCheck()` | `{ state, message }` | no (reads the result) |
| `waitForLaunchCheck(timeoutMs = 30000, intervalMs = 1000)` | `{ state, message }` once not `"pending"` | no |
| `quit()` | quits the app | no |

### LicenseStatus

| Field | |
|---|---|
| `licensed` | This session is licensed |
| `configured` | false while the IDs are missing or `PASTE…` placeholders |
| `environment` | `"production"` or `"sandbox"` |
| `label` | This computer's name as recorded in Polar (when licensed) |
| `displayKey` | Masked key, e.g. `****-E304DA` (when licensed) |
| `activatedAt` | ISO date of the activation (when licensed) |
| `kind` | `"paid"` or `"trial"` (when licensed); decided by the key's benefit |
| `expiresAt` | Polar's end date, ISO 8601 (trial keys) |
| `trialDaysLeft` | Trial only: whole days left, rounded up |
| `trialEnded` | This computer's trial had ended when the app started (`licensed` is false) |
| `thisComputer` | This computer's name (always) |
| `deactivated` | This computer had an activation that Polar has since reported gone (an ended trial is `trialEnded` instead) |
| `previousKey`, `previousActivatedAt` | That old activation's (or ended trial's) masked key and date |

### Launch-check states

| `state` | `message` |
|---|---|
| `pending` | Checking with Polar in the background… |
| `notLicensed` | Not activated. |
| `confirmed` | License confirmed. · on a trial: Trial confirmed: 9 days left. · right after an activation: Activated with Polar. |
| `deactivated` | This license has been deactivated. The app keeps working until you close it; next time it opens, it will ask for a license key. · a trial Polar reports expired: Your trial has ended. The app keeps working… |
| `offline` | License not checked this time (no connection). Nothing changed. |

### Error kinds

| `kind` | When |
|---|---|
| `notConfigured` | IDs missing or placeholders |
| `emptyKey` | Nothing pasted |
| `notRecognized` | Polar doesn't know the key (404) |
| `wrongProduct` | A real key for another of your products |
| `inUseElsewhere` | Activation limit reached by another computer |
| `deactivated` | Revoked or disabled key |
| `expired` | Key past its end date (e.g. an ended trial) |
| `network` | No connection or timeout |
| `storage` | The license file couldn't be written or deleted |
| `nothingToRelease` | `release()` with no active license |
| `unexpected` | Anything else |

`message` is always customer-ready; show it as it is.

---

## createLicensing(options) — no Electron

```js
const { createLicensing, production } = require("electron-polar-license-package/core");
const l = createLicensing({ environment: production("ORG", "BENEFIT"), dir: "/path/to/folder" });
await l.activate(key); l.status(); await l.launchCheck(); await l.release();
```

| Option | |
|---|---|
| `environment`, `dir` | required |
| `supportContact`, `reclaimUrl`, `fileName`, `appName`, `appVersion` | as above |
| `debug` | dev behavior: honors `POLAR_API_BASE_OVERRIDE` / `LICENSE_TEST_*`, adds "(Test build…)" hints |
| `fetch` | default `globalThis.fetch` (Electron passes `net.fetch`) |
| `log` | default `console.error` |

Here `status()` always reads the file (no session freeze); that's done in
`setupPolarLicense()`.

## Without the package preload

With `registerPreload: false`, expose the calls yourself. The IPC channel
is `"polar-license"`; send `{ command, args }` with `command` one of
`status`, `activate` (`args: { key }`), `release`, `launchCheck`, `quit`.
Each answer is `{ ok: true, value }` or `{ ok: false, error: { kind, message } }`.
`preload.js` in the package is a 40-line example.
