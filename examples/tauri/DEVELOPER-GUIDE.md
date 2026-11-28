# Polar licensing for desktop apps: developer guide

How licensing works with Polar.sh and `tauri-plugin-polar-license`, every caveat a
developer runs into, and what each one means for you.

**How to read the source tags.** Every behavior in this guide is tagged with where it
comes from:

| Tag | Meaning |
|---|---|
| **[Docs]** | Stated in Polar's or Cloudflare's own documentation (linked under Sources) |
| **[Tested]** | Observed in real sandbox/production testing, 12–15 Nov 2026. Polar's docs don't state it. |
| **[Design]** | How this plugin behaves, by our choice |

Where Polar's docs and real behavior disagree, both are shown.

---

## Contents

1. [Terminology](#1-terminology)
2. [The system at a glance](#2-the-system-at-a-glance)
3. [The Polar process, end to end](#3-the-polar-process-end-to-end)
4. [How the plugin uses Polar](#4-how-the-plugin-uses-polar)
5. [In practice: walkthroughs](#5-in-practice-walkthroughs)
6. [Caveats and their impact on you](#6-caveats-and-their-impact-on-you)
7. [Tracking activations](#7-tracking-activations)
8. [Support playbook](#8-support-playbook)
9. [API reference used by the plugin](#9-api-reference-used-by-the-plugin)
10. [Sources](#10-sources)

---

## 1. Terminology

### Polar side

| Term | Meaning |
|---|---|
| **Organization** | Your seller account in Polar. Identified by an **organization ID** (a UUID). |
| **Sandbox** | Polar's test environment (`sandbox.polar.sh`, API `sandbox-api.polar.sh`): fake money and test cards. **A completely separate world** from production, with its own organization, products, IDs and keys. [Docs] |
| **Production** | The real Polar (`polar.sh`, API `api.polar.sh`). Real money. |
| **Product** | What a customer buys, e.g. "Voxel Feedback Volume". Has a price (or is free) and one or more benefits. |
| **Benefit** | Something a customer gets by buying a product. Each benefit has a **benefit ID**. |
| **License Keys benefit** | The benefit type that issues a license key. Its settings: activation limit, whether customers can deactivate, expiration, usage limit. [Docs] |
| **Benefit grant** | The record that a specific customer received a specific benefit. A License Keys grant points to the license key it created. |
| **License key** | The record Polar creates for a buyer. It has an ID, a **key string** (what the customer types), a **display key** (masked, e.g. `****-E304DA`), a **status**, an activation limit, and a list of activations. |
| **Status** | `granted`, `revoked` or `disabled`. [Docs] See caveats C4 and C5 for how they actually behave. |
| **Activation** | One computer's claim on a key. Has an **activation ID**, a **label** and **meta** (custom data). Counts toward the activation limit until it's released. |
| **Activation limit** | The maximum number of simultaneous activations per key, set on the benefit (and changeable per key via the API). [Docs] |
| **Release** (Polar: *deactivate*) | Deleting one activation, which frees its slot. |
| **Revoke** | Setting a key's status to revoked. In practice, permanent. [Tested] |
| **Disable** | Setting a key's status to disabled. Reversible. [Tested] |
| **Rotate** | Replacing a key's string with a new one. The license record, its status and its activations stay. [Docs + Tested] |
| **Validate** | Asking Polar "is this key (and optionally this activation) valid right now?" |
| **Customer portal** | Polar's page for buyers at `polar.sh/<org-slug>/portal`. Signing in uses a one-time email code. |
| **Checkout link** | A shareable link that opens Polar's checkout for a product. Can have a **Success URL** (where buyers go after paying). [Docs] |
| **Discount code** | A percentage or fixed reduction. Can be restricted to products and capped in redemptions. [Docs] |
| **Organization Access Token** (`polar_oat_…`) | A secret API token for your organization, with chosen **scopes** (e.g. `license_keys:read`). **Must never be inside an app.** |

### Plugin side

| Term | Meaning |
|---|---|
| **License file** (`license.json`) | What the app saves after activating: key, activation ID, environment, benefit, machine fingerprint, revoked flag. Stored in the OS app-data folder. [Design] |
| **Machine fingerprint** | A SHA-256 hash of the OS machine ID (macOS hardware UUID, Windows MachineGuid, Linux `/etc/machine-id`). Stored in the license file and in the activation's `meta.machine` in Polar. The raw ID is never sent. [Design] |
| **Label** | The computer's name, sent with each activation so you can recognize it in Polar. [Design] |
| **Gate** | The activation popup. The app's main window/engine doesn't start until the license is valid. [Design] |
| **Launch check** | A background validation at each launch, after the app has already started. Never blocks. [Design] |
| **Reclaim** | Releasing *this same computer's* old activation so it can activate again. Needs the Worker. [Design] |
| **Worker** | An optional small server (Cloudflare Worker, free tier) that holds your access token and performs reclaim. [Design] |
| **Environment** | Which Polar a build talks to: sandbox or production. Chosen at build time. [Design] |

---

## 2. The system at a glance

```
                 ┌──────────────────────── POLAR ────────────────────────┐
                 │  Organization → Product → License Keys benefit        │
                 │  Purchase → License key (status, limit, activations)  │
                 └───────▲───────────────────────────────▲───────────────┘
   public endpoints      │                               │  your access token
   (no secret needed)    │                               │  (never in the app)
                 ┌───────┴─────────┐            ┌────────┴─────────┐
                 │   YOUR APP      │──(optional)─►   WORKER         │
                 │ activate        │  "limit     │  reclaim:        │
                 │ launch check    │   reached"  │  release THIS    │
                 │ release         │             │  computer's old  │
                 │ license.json    │             │  activation      │
                 └─────────────────┘             └──────────────────┘
```

- **Everything a customer normally does** (activate, launch, release) goes **directly from the app to Polar's public endpoints**. No server of yours is involved.
- **The Worker is optional.** It exists only because reading a key's list of activations needs your secret token.

---

## 3. The Polar process, end to end

### 3.1 Set up the product (once per app, in each environment)

1. **Pick the environment.** Do everything once in **sandbox** for testing and again in **production** for selling. Nothing carries over between them. [Docs]
2. **Create the product.** Pricing: one-time paid, or Free. Free products never ask for a card. [Docs]
3. **Attach a License Keys benefit.** Its settings [Docs]:
   - **Activation limit:** must be **on** for apps that activate. Polar refuses activation on keys that don't support activations. Set the number per your policy, e.g. 1 for one computer or 3 for three.
   - **Allow customers to deactivate:** lets customers release their own activations from the customer portal (but see C9).
   - **Expiration:** off for perpetual licenses.
   - **Usage limit:** off (not used by this plugin).
4. **Copy the two IDs** the app needs: the **organization ID** and the **benefit ID**.
5. **(Optional) Create an Organization Access Token** with `license_keys:read`, but only if you run the Worker.

### 3.2 A customer buys

1. The customer opens your checkout link and pays.
2. Polar creates an order, grants the benefit, and issues a **license key** (status `granted`). Polar's docs say the key is *"automatically generated and granted to customers who purchase"*. [Docs]
3. **How the customer receives the key.** Polar's docs say it's *"easily accessible to them under their purchases page"* and in the customer portal. [Docs] See C9 for what testing showed.

### 3.3 The key's life

| Action | Who | Effect on the key | Effect on activations |
|---|---|---|---|
| **Activate** | App (customer) | none | +1 activation, with label and meta |
| **Validate** | App | none | none |
| **Release** (deactivate) | App ("Release this machine"), Worker, or you | none | −1 activation |
| **Disable** | You | status → `disabled`: activation and validation refused | stay recorded, still count |
| **Re-enable** (from disabled) | You | status → `granted`: works again [Tested] | unchanged |
| **Revoke** | You, or a refund with "revoke benefits" | status → `revoked`: **permanently dead** [Tested] | stay recorded, still count |
| **Rotate** | You or the customer | new key string; old string stops working | **unchanged** [Tested] |
| **Change activation limit** | You (API) | new limit for that one key [Docs] | unchanged |

### 3.4 Refunds

- **Dashboard refund:** the "revoke benefits" option is **selected by default**, so the key is revoked. [Docs]
- **API refund:** `revoke_benefits` **defaults to false**, so the key keeps working unless you send `true`. Only allowed for one-time orders. [Docs]
- **Refunds Polar issues itself** to prevent a chargeback also revoke benefits. [Docs]
- **Partial refunds:** the docs don't say what happens.

### 3.5 Getting a key without a normal purchase

There's **no way to create a license key directly**: no dashboard button and no API call. [Docs: API reference lists none] Every key comes from an order. Options:

- **A free product with the same License Keys benefit.** Keys from it behave identically, because the app checks the benefit, not the product. Keep its checkout link private.
- **A 100% discount code,** restricted to the product and capped in redemptions.

---

## 4. How the plugin uses Polar

### 4.1 First launch: the gate

1. The app opens. There's no license file, so the **gate** (activation popup) shows. The main window/engine isn't started.
2. The customer pastes the key. The app calls **activate** with: key, organization ID, label (computer name), `meta.machine` (fingerprint).
3. Polar answers:
   - **200:** the app checks that the key's **benefit ID matches this app**. If not, it releases the activation immediately and refuses ("different product"). If yes, it saves `license.json` and starts the app.
   - **403 limit reached:** see 4.4.
   - **404:** "not recognized" (typo, wrong environment, or a dead key).

### 4.2 Every later launch

1. The app reads `license.json`. It must match this build's environment and benefit, and **this computer's fingerprint**. A copied file doesn't match on another computer.
2. If it matches, **the app starts immediately, with no network wait.**
3. In the background, the **launch check** validates the activation with Polar:
   - **valid:** "License confirmed." on the License card;
   - **Polar says not found** (revoked, disabled, expired or released): the file is marked revoked. **The current session keeps running.** The gate appears at the next launch;
   - **offline, timeout, or anything unclear:** nothing changes.

### 4.3 Release this machine

On the License card: **Release this machine**, then click again within 4 seconds to confirm. The app releases the activation in Polar, deletes `license.json` and quits. The key can now be activated on any computer.

### 4.4 "Limit reached"

Polar says "activation limit reached" whenever all slots are taken, **including by this computer's own old activation**. The app then:

1. **Worker configured:** it asks the Worker, which validates the key:
   - **key not valid** → *"This license key has been deactivated."*;
   - **valid, and an activation carries this computer's fingerprint** → the Worker releases it, and the app activates again automatically;
   - **valid, but no activation from this computer** → *"…already activated on another computer…"*.
2. **No Worker:** *"…already activated on another computer…"*, even if the slot is this computer's own (see C7). The one exception: if this computer's saved license shows the key was revoked, the app says *"…deactivated."*

### 4.5 What customers see

| Situation | Message |
|---|---|
| Typo / unknown key | That license key wasn't recognized. Check that you pasted the whole key. |
| Another product's key | This license key is for a different product… |
| All slots used by other computers | This license key is already activated on another computer. Each key works on one computer at a time. To move it here, open the app on the other computer and click "Release this machine" in the License section, then try again. |
| Key revoked / disabled | This license key has been deactivated. |
| No internet at activation | Couldn't connect to the license server. Check your internet connection and try again. |

Every message ends with *"Need help? Contact <SUPPORT_CONTACT>."* Polar's raw replies go only to the developer log (`[license] …` lines), never to customers.

---

## 5. In practice: walkthroughs

Activation limit **1** in all of these. "Polar shows" means the key's activation count.

### 5.1 Normal purchase and use

| Step | Customer sees | Polar shows |
|---|---|---|
| Buys, receives the key | — | key `granted`, 0 activations |
| Opens the app, pastes the key | gate closes, app runs | 1 activation, labelled "Mayas-MacBook-Pro" |
| Next day, opens the app on a plane | app runs immediately; card: "License not checked this time (no connection)" | unchanged |
| Opens it at home | "License confirmed." | unchanged |

### 5.2 Moving to a new computer

| Step | Customer sees | Polar shows |
|---|---|---|
| On the new laptop, pastes the key | "already activated on another computer…" | 1 activation (old Mac) |
| On the old Mac: License → Release this machine ×2 | "Released. Quitting…" | 0 activations |
| On the new laptop, pastes the key again | app runs | 1 activation (new laptop) |

### 5.3 Someone shares their key

| Step | Who / sees | Polar shows |
|---|---|---|
| Friend pastes the shared key | "already activated on another computer…" | 1 activation (owner's) |
| Owner releases, friend activates | friend's app runs; the owner's app asks for a key from its next launch | 1 activation, **different label** |
| They keep swapping | each swap needs a release | the label keeps changing (see section 7) |

### 5.4 You disable a key, then re-enable it

| Step | Customer sees | Polar shows |
|---|---|---|
| You disable it | current session keeps running | status `disabled` |
| Next launch | app runs; card: "This license has been deactivated…" | |
| Launch after that | gate appears; pasting the key while it's disabled is refused | |
| You re-enable it | pasting the key: app runs [Tested] | status `granted` |

### 5.5 You revoke a key (or refund with revoke)

| Step | Customer sees | Polar shows |
|---|---|---|
| You revoke it | session keeps running | status `revoked` |
| Next launch → launch after | card warns → gate; pasting the key: "deactivated" | |
| You set it back to active, or rotate it | **still "deactivated"** [Tested] | the key is dead |
| To restore access | issue a **new key** (free product or 100% code) | new key, new activations |

---

### 5.6 A free trial, then a purchase

1. The customer checks out your free trial product ($0) and gets a trial key in Polar's email.
2. They activate it: *"Your 14-day trial has started"*. About shows *Trial — 14 days left*.
3. Each launch counts down from the saved end date, online or offline.
4. They buy the full version and paste the paid key into About: *"Thank you!"*. The trial's activation is released; the computer now has a full license that never expires.
5. If they don't buy: at the first launch on or after the end date, the License required window says *"Your trial has ended"*. A session that started before the end keeps running.

Setup and test steps: [LICENSING.md, Part 3c](LICENSING.md#part-3c--paid-and-trial-keys).

## 6. Caveats and their impact on you

Each caveat gives: **what happens**, **impact on you**, and **what to do**.

### C1. Sandbox and production are separate worlds  [Docs + Tested]
- **What:** different organization IDs, benefit IDs and keys. A production key sent to the sandbox, or the reverse, is "not recognized". The test card `4242 4242 4242 4242` only works in the sandbox.
- **Impact:** the most common "nothing works" cause during testing.
- **Do:** keep both ID sets in config. Development builds say *"(Test build: using sandbox Polar.)"* in their messages; check that before debugging anything else.

### C2. Sandbox emails only reach organization members  [Docs + Tested]
- **What:** the docs say sandbox emails go only to members of your organization. In testing, only the **owner** email ever received the key email. Other addresses, even after being added as members, got a receipt without the key.
- **Impact:** you can't fully test the customer's key-delivery experience in the sandbox.
- **Do:** test delivery once in production with a free product or a 100% code.

### C3. Every key needs an activation limit  [Docs]
- **What:** Polar refuses activation on keys whose benefit has no activation limit.
- **Do:** always set one on the License Keys benefit.

### C4. Revoke is permanent; disable is reversible  [Tested; Docs silent]
- **What:** the docs list `granted / revoked / disabled` but don't say what they mean or which changes are allowed. In testing, a revoked key stayed dead after being set back to active and after rotation. A disabled key worked again after re-enabling.
- **Impact:** a revoke can't be undone. A customer whose key was revoked by mistake needs a **new order** to get a new key.
- **Do:** **disable** for anything temporary or uncertain. **Revoke** only for final decisions (refunds, confirmed abuse).

### C5. Rotating changes the string only  [Docs + Tested]
- **What:** a new key string; the same status and the same activations. Rotating a revoked key doesn't revive it. Rotating doesn't free slots.
- **Do:** rotate only when a key **string** has leaked.

### C6. Activations never expire on their own  [Docs + Tested]
- **What:** an activation counts until it's released. Polar doesn't know that a computer was wiped, sold or broken.
- **Impact:** with a low limit, customers who change computers without releasing will contact you.
- **Do:** choose a limit that fits how your customers work. Know how to release activations (section 8).

### C7. A lost license file blocks the same computer  [Design]
- **What:** the app proves "this slot is mine" with the activation ID in `license.json`. If the file is lost (app data deleted, reinstall), Polar still counts the old activation, and **without the Worker** the computer is told "another computer".
- **Impact:** a support ticket per case.
- **Do:** either release it manually (section 8), or run the Worker. With the Worker, recovery is automatic on all OSes after app-data loss and app reinstalls, and on macOS after an OS reinstall. On Windows and Linux, an OS reinstall creates a new machine ID, so it stays manual.

### C8. No direct key creation  [Docs]
- **What:** no button or API call creates a key. Keys come only from orders.
- **Impact:** replacements, gifts and press copies all need an order.
- **Do:** keep a private free product with the same benefit, or a capped 100% code.

### C9. The customer portal may not show keys  [Docs vs Tested]
- **What:** the docs say keys are visible to customers and that customers can deactivate activations and rotate keys there. In testing (Nov 2026), the portal showed only Overview, Orders, Usage and Billing, with no keys.
- **Impact:** don't tell customers "find your key in the portal" or "release it in the portal" until you've confirmed it works in your production account.
- **Do:** point customers to the key email, and to you, for releases.

### C10. Refund defaults differ between dashboard and API  [Docs]
- **What:** dashboard refunds revoke the key by default; API refunds don't unless `revoke_benefits: true`.
- **Do:** if you automate refunds, send `revoke_benefits: true`.

### C11. Revocations reach the app only at launch, while online  [Design]
- **What:** the launch check runs once per launch, in the background. A revoked key keeps the current session running, shows the gate at the *next* launch, and does nothing on a machine that never goes online.
- **Why:** so licensing can never interrupt a live show.
- **Impact:** a refunded customer can keep using an offline machine.

### C12. The first activation needs internet  [Design]
- **What:** after that, the app works offline indefinitely.

### C13. Client-side protection can be bypassed  [Design]
- **What:** the license file isn't cryptographically signed, and any app can be patched. A hand-made license file is caught by the launch check whenever that computer is online (Polar has no such activation).
- **Impact:** this deters casual sharing; it doesn't stop a determined cracker.
- **Do:** rely on the activation limit and on activation tracking (section 7).

### C14. Never put your access token in the app  [Design]
- **What:** the app only uses Polar's **public** license endpoints. Reading activations needs the token, so that's what the Worker is for.

### C15. Never change these after shipping  [Design]
- **What:** the app's **bundle identifier** decides where `license.json` lives. Changing it makes every customer's file "disappear" (C7 for everyone). Changing the **organization ID** or **benefit ID** makes every saved license stop matching.

### C16. Machine identity can change  [Design]
- **What:** a hardware change (e.g. a logic board), a Windows or Linux OS reinstall, or a VM clone changes the machine ID, so the computer counts as new.
- **Impact:** an occasional support release.

### C17. Activation management in the dashboard isn't documented  [Docs gap]
- **What:** Polar's docs describe viewing and releasing activations through the **API** (`GET /v1/license-keys/{id}`, deactivate), not where the dashboard shows them.
- **Do:** confirm in your dashboard where a key's activations appear, before you need it for support.

### C18. The Worker's free-tier limits  [Docs]
- **What:** Cloudflare's free plan allows 100,000 requests per day **per account** (shared by all your Workers) and 100 Workers per account. The Worker is only called on "limit reached".

### C19. macOS unsigned builds  [Design]
- **What:** without an Apple Developer ID and notarization, users go to System Settings → Privacy & Security → **Open Anyway**. If macOS says the app **"is damaged"** instead, the build wasn't signed at all.
- **Do:** test a browser-downloaded build on a second Mac once.

---

## 7. Tracking activations

Polar keeps, for every key:

| Data | Where it comes from |
|---|---|
| status (`granted` / `revoked` / `disabled`) | Polar |
| activation limit | benefit, or per key |
| each activation's **label** | computer name, sent by the app |
| each activation's **meta.machine** | fingerprint, sent by the app |
| each activation's **created_at** | Polar |
| buyer email | the order |

**What sharing looks like in that data:**
- **The label or machine fingerprint keeps changing** on one key: releases and re-activations alternating between different computers (5.3).
- **Many activations created over a short time** on one key.
- **Keys at their limit**, combined with "another computer" support requests from someone who isn't the buyer.

**What you can do about it:**
- **Disable** the key while you look into it (reversible).
- **Revoke** it if it's confirmed (permanent).
- **Lower that key's activation limit** (`PATCH /v1/license-keys/{id}`).

**How to read it:** `GET /v1/license-keys/{id}` returns the activations with labels and `meta` (needs `license_keys:read`). `GET /v1/license-keys?organization_id=…&benefit_id=…` lists all keys.

---

## 8. Support playbook

| Customer says | Likely cause | Action |
|---|---|---|
| "It says already activated on another computer" | They changed computers without releasing, or lost their app data (C6, C7) | Have them release on the old computer; otherwise release the activation yourself (API / dashboard). With the Worker, the same-computer case fixes itself. |
| "It says my key isn't recognized" | Typo, or an incomplete paste | Ask them to paste the full key from the email. |
| "It says deactivated" | You disabled or revoked it, or it was refunded | Disabled → re-enable when resolved. Revoked → issue a new key if appropriate (C4, C8). |
| "I never got my key" | Email delivery (C2, C9) | Look up their order or key in Polar and send it to them. |
| "Can I use it on two computers?" | Limit 1 | Raise that key's limit (API), or explain the release step (5.2). |

---

## 9. API reference used by the plugin

| Call | Auth | Used by | Purpose |
|---|---|---|---|
| `POST /v1/customer-portal/license-keys/activate` | none (public) | app | create an activation (key, organization_id, label, meta) |
| `POST /v1/customer-portal/license-keys/validate` | none | app (launch check), Worker | check a key, or a key + activation |
| `POST /v1/customer-portal/license-keys/deactivate` | none | app (release), Worker (reclaim) | delete an activation (key, organization_id, activation_id) → 204 |
| `GET /v1/license-keys/{id}` | access token, `license_keys:read` | Worker, you | the key with its activations (label, meta) |
| `GET /v1/license-keys` | access token | you | list keys by organization / benefit |
| `PATCH /v1/license-keys/{id}` | access token | you | change status or activation limit |

Base URL: `https://api.polar.sh` (production) or `https://sandbox-api.polar.sh` (sandbox).

---

## 10. Sources

- Polar docs: License Keys — https://polar.sh/docs/features/benefits/license-keys
- Polar API: License keys endpoints — https://www.mintlify.com/polarsource/polar/api-reference/license-keys
- Polar API: Activate — https://polar.sh/docs/api-reference/customer-portal/license-keys/activate
- Polar API: Validate — https://polar.sh/docs/api-reference/customer-portal/license-keys/validate
- Polar API: Deactivate — https://polar.sh/docs/api-reference/license_keys/deactivate-license-key
- Polar API: Get license key — https://polar.sh/docs/api-reference/license_keys/get-license-key
- Polar API: Update license key — https://polar.sh/docs/api-reference/license_keys/update-license-key
- Polar docs: Refunds — https://polar.sh/docs/features/refunds
- Polar API: Create refund (`revoke_benefits`) — https://polar.sh/docs/api-reference/refunds/create-refund.md
- Polar docs: Discounts — https://polar.sh/docs/features/discounts.md
- Polar docs: Products (free products) — https://polar.sh/docs/features/products.md
- Polar docs: Sandbox — https://polar.sh/docs/integrate/sandbox
- Polar docs: Customer portal — https://polar.sh/docs/features/customer-portal/introduction.md
- Cloudflare Workers pricing — https://developers.cloudflare.com/workers/platform/pricing/
- Cloudflare Workers limits — https://developers.cloudflare.com/workers/platform/limits/
