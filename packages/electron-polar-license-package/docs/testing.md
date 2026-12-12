# Testing

Two suites, both against a fake Polar (`tools/mock-polar.py` at the repo root) that answers
the way Polar's API docs say Polar answers, including the behavior found by
testing real production (a revoked-then-re-enabled key still counts its old
activation). It also serves `/api/reclaim` with the Worker's logic.

| Key | Mock behavior |
|---|---|
| `GOOD-KEY`, `GOOD-KEY-2`, `GOOD-KEY-3` | Valid for the test benefit, 1 activation |
| `TRIAL-KEY`, `TRIAL-KEY-2` | Valid for the trial benefit (`22222222-…`), 1 activation, expire 14 days after the mock first sees them |
| `OTHER-PRODUCT-KEY` | Valid, but for another benefit |
| anything else | 404 ResourceNotFound |

Seller actions: `POST /mock/revoke` and `/mock/reinstate` with `{"key": …}`;
`/mock/expire` (end date moves to the past) and `/mock/set-expiry` with
`{"key", "expires_at"}`. Expired keys answer like Polar's server code:
activate → 403 "License key has expired." (before the limit check),
validate → 404 ResourceNotFound "License key has expired.".

## 1. Logic, in Node (no Electron)

All in the **regular Mac Terminal**, in the package folder:

```
npm test
```

It starts the mock on port 8787, runs `test/core.test.js`, and stops the
mock. Expected, at the end:

```
ℹ pass 7
ℹ fail 0
```

The customer-scenario test prints what a customer would see at each step:
typo'd key, other product, activate, launch check (valid, offline,
revoked), re-entering a revoked key, the seller re-enabling it, a second
computer, a copied license file, release and move, and reclaim after a lost
file (with the Worker up, down, and with a revoked key).

The trial-scenario test: a trial key (14 days left), a day-10 launch (4
left), a launch after the end with no network (gate, "trial ended"), the
running session untouched, Polar expiring it (the launch check says "Your
trial has ended"), re-entering the ended key (`expired`), the seller
extending it (same activation reused), upgrading with a paid key (trial slot
released), a paid computer offline 400 days later, and trials turned off
(`wrongProduct`). Two more tests: placeholder trial IDs, and license files
from before trials existed loading as paid.

## 2. In a real Electron window

```
npm run test:electron
```

It opens a small app (`examples/minimal/`, the minimal example) that uses `setupPolarLicense`
and the drop-in UI, and drives it through four launches. Expected, at the
end:

```
All Electron checks passed.
```

The checks: the gate and its details rows; a wrong key's message; a good
key closing the gate and running `onLicensed`; a licensed relaunch with no
gate and `onLicensed` at launch; the launch check confirming; the panel;
after the seller revokes, a launch that keeps running with no gate (the
session status) while the check reports `deactivated`; the next launch
showing the gate as "Deactivated" and not starting the app; the re-enabled
key activating again; release deleting the file. Then trials: a trial key's
"Your 14-day trial has started" popup; the panel's *License: Trial — 14
days left* and *Trial ends* rows and its key field; a typo there keeping the
trial; a paid key there upgrading with a "Thank you!" popup; Polar expiring
a second trial key, the next launch's check reporting "Your trial has
ended" with the session running, and the launch after that showing the gate
as "Your trial has ended" without starting the app.

The windows open and close on their own (about 30 seconds). Port 9333 is
used for remote debugging and 8787 for the mock; both must be free.

## Against real Polar

Use the sandbox and a test-card purchase, or production with a free product
or a 100% discount code. The example app's `LICENSING.md` walks through it
step by step.
