// Polar key delivery — gives buyers their license key and lets them get it
// again any time, without depending on Polar's own emails or portal.
// Also: /api/reclaim, which lets the app recover its own activation after
// its local license file is lost (see the section "Reclaim" below).
//
// Two pages:
//
//   /thanks?checkout_id=<id>   Polar sends the buyer here right after paying
//                              (set as the checkout link's Success URL).
//                              Shows the key with three ways to keep it:
//                              Copy · Download key file · Email me this key.
//
//   /keys                      "Email me my license keys" — any time later.
//                              Buyer types their purchase email; if that
//                              address has keys, they're emailed TO THAT
//                              ADDRESS. The page never shows keys itself, so
//                              typing someone else's email reveals nothing.
//
// How keys are found (with YOUR Polar token, which never reaches a browser):
//   checkout → customer_id                     GET /v1/checkouts/{id}
//   email    → customer_id                     GET /v1/customers?email=…
//   customer → license key IDs                 GET /v1/benefits/{benefit}/grants?customer_id=…
//   key ID   → full key                        GET /v1/license-keys/{id}
//
// Emails are sent by YOU through Resend (resend.com), so they behave the same
// in Polar's sandbox and in production, for any address.
//
// Settings — config.env (non-secret), uploaded by deploy.sh:
//   POLAR_API_BASE      https://sandbox-api.polar.sh  or  https://api.polar.sh
//   POLAR_BENEFIT_IDS   License Key benefit ID(s), comma-separated
//   POLAR_ORGANIZATION_ID  your Polar organization ID (for /api/reclaim)
//   MAIL_FROM           e.g.  Junkpile <keys@mail.yourdomain.com>  (domain verified in Resend)
//   REPLY_TO            optional, e.g. you@gmail.com — where customer replies go
// Secrets — secrets.env on your Mac only, uploaded by deploy.sh:
//   POLAR_ACCESS_TOKEN  scopes: checkouts:read, customers:read,
//                               benefits:read, license_keys:read
//   RESEND_API_KEY      from resend.com → API Keys

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;
const RESEND_COOLDOWN_SECONDS = 600; // one email per address/checkout per 10 minutes

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

async function polar(env, path) {
  const res = await fetch(`${env.POLAR_API_BASE.replace(/\/$/, "")}${path}`, {
    headers: { authorization: `Bearer ${env.POLAR_ACCESS_TOKEN}`, accept: "application/json" },
  });
  let body = null;
  try { body = await res.json(); } catch { /* not JSON */ }
  return { status: res.status, body };
}

// 401 and 403 mean different things, so say which one it is.
//   401: Polar doesn't accept the token at all: it's mistyped, expired or
//        deleted, or it belongs to the other Polar (sandbox vs production,
//        see POLAR_API_BASE in config.env).
//   403: the token is valid but is missing this scope.
function scopeError(status, scope) {
  if (status === 401) {
    return { state: "error", message: "Key delivery can't read Polar data. Polar rejected the access token: it's invalid, expired, or from the other Polar (sandbox vs production)." };
  }
  if (status === 403) {
    return { state: "error", message: `Key delivery can't read Polar data. The Polar access token needs the ${scope} scope.` };
  }
  return null;
}

function benefitIds(env) {
  return String(env.POLAR_BENEFIT_IDS || "").split(",").map((s) => s.trim()).filter(Boolean);
}

// All license keys this customer holds for the configured benefit(s).
// Returns { keys: [{ key, displayKey, product, status }] } or { error }.
async function keysForCustomer(env, customerId, preferredBenefits = new Set()) {
  const ids = benefitIds(env);
  const ordered = ids.filter((id) => preferredBenefits.has(id)).concat(ids.filter((id) => !preferredBenefits.has(id)));
  const keys = [];
  for (const benefitId of ordered) {
    const grants = await polar(env, `/v1/benefits/${benefitId}/grants?customer_id=${customerId}&is_granted=true&limit=100`);
    const err = scopeError(grants.status, "benefits:read");
    if (err) return { error: err };
    if (grants.status !== 200) continue;
    const items = (grants.body.items || [])
      .filter((g) => g.properties && g.properties.license_key_id)
      .sort((a, b) => String(b.granted_at).localeCompare(String(a.granted_at)));
    for (const g of items) {
      const lk = await polar(env, `/v1/license-keys/${g.properties.license_key_id}`);
      const err2 = scopeError(lk.status, "license_keys:read");
      if (err2) return { error: err2 };
      if (lk.status !== 200) continue;
      keys.push({
        key: lk.body.key,
        displayKey: lk.body.display_key,
        status: lk.body.status,
        product: (g.benefit && g.benefit.description) || "License key",
      });
    }
  }
  return { keys };
}

// For the /thanks page. Internal result also carries the buyer's email.
//   { state: "ready", key, product, email } | { state: "pending"|"error", message }
export async function lookupKey(env, checkoutId) {
  if (!UUID.test(checkoutId || "")) {
    return { state: "error", message: "This link is missing its checkout ID. Use the link from the page you were sent to after paying." };
  }
  if (!env.POLAR_ACCESS_TOKEN) return { state: "error", message: "Key delivery isn't configured yet (no Polar access token)." };

  const checkout = await polar(env, `/v1/checkouts/${checkoutId}`);
  if (checkout.status === 404) return { state: "error", message: "That checkout wasn't found." };
  const err = scopeError(checkout.status, "checkouts:read");
  if (err) return err;
  if (checkout.status !== 200) return { state: "pending", message: `Waiting on Polar (checkout ${checkout.status})…` };

  const c = checkout.body;
  if (c.status === "confirmed" || c.status === "open") return { state: "pending", message: "Confirming your payment…" };
  if (c.status !== "succeeded") return { state: "error", message: `This checkout is "${c.status}", so no key was issued.` };
  if (!c.customer_id) return { state: "pending", message: "Preparing your key…" };

  const productBenefits = new Set(
    [c.product, ...(c.products || [])].filter(Boolean).flatMap((p) => (p.benefits || []).map((b) => b.id)),
  );
  const found = await keysForCustomer(env, c.customer_id, productBenefits);
  if (found.error) return found.error;
  if (!found.keys.length) return { state: "pending", message: "Preparing your key…" };
  return {
    state: "ready",
    key: found.keys[0].key,
    product: (c.product && c.product.name) || found.keys[0].product,
    email: c.customer_email || null,
  };
}

// ── Sending email (Resend) ──────────────────────────────────────────────

async function sendKeysEmail(env, to, keys, origin) {
  if (!env.RESEND_API_KEY || !env.MAIL_FROM) throw new Error("Email isn't configured (RESEND_API_KEY / MAIL_FROM).");
  const plural = keys.length > 1;
  const text = [
    `Here ${plural ? "are your license keys" : "is your license key"}.`,
    "",
    ...keys.map((k) => `${k.product}\n${k.key}${k.status && k.status !== "granted" ? `  (${k.status})` : ""}\n`),
    "To activate: open the app, paste the key into the activation window, and click Activate.",
    "Each key works on one computer at a time.",
    "",
    `Need this again later? ${origin}/keys`,
  ].join("\n");
  const html = `<div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;max-width:520px;color:#111">
<p>Here ${plural ? "are your license keys" : "is your license key"}.</p>
${keys.map((k) => `<p style="margin:18px 0 4px;color:#555;font-size:13px">${escapeHtml(k.product)}${k.status && k.status !== "granted" ? ` (${escapeHtml(k.status)})` : ""}</p>
<p style="margin:0;padding:12px;border:1px solid #ddd;border-radius:8px;background:#f6f7f9;font:15px ui-monospace,Menlo,monospace">${escapeHtml(k.key)}</p>`).join("")}
<p style="margin-top:20px">To activate: open the app, paste the key into the activation window, and click <b>Activate</b>. Each key works on one computer at a time.</p>
<p style="color:#555;font-size:13px">Need this again later? <a href="${origin}/keys">${origin}/keys</a></p></div>`;

  const res = await fetch(`${(env.RESEND_API_BASE || "https://api.resend.com").replace(/\/$/, "")}/emails`, {
    method: "POST",
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({
      from: env.MAIL_FROM,
      to: [to],
      ...(env.REPLY_TO ? { reply_to: env.REPLY_TO } : {}),
      subject: plural ? "Your license keys" : "Your license key",
      text,
      html,
    }),
  });
  if (!res.ok) throw new Error(`Resend answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

// Stops someone from flooding an inbox. Uses Cloudflare's built-in cache,
// so there's nothing extra to set up. (Absent in local tests → no limit.)
async function cooledDown(bucket) {
  if (typeof caches === "undefined" || !caches.default) return true;
  const req = new Request(`https://cooldown.local/${encodeURIComponent(bucket)}`);
  if (await caches.default.match(req)) return false;
  await caches.default.put(req, new Response("1", { headers: { "cache-control": `max-age=${RESEND_COOLDOWN_SECONDS}` } }));
  return true;
}

// /api/email-key — "Email me this key" on the /thanks page.
// Always sends to the email on the checkout, never to an address typed in.
export async function emailCheckoutKey(env, checkoutId, origin) {
  const r = await lookupKey(env, checkoutId);
  if (r.state !== "ready") return { ok: false, message: r.message || "Your key isn't ready yet." };
  if (!r.email) return { ok: false, message: "Polar didn't record an email for this purchase. Use Copy or Download instead." };
  if (!(await cooledDown(`checkout:${checkoutId}`))) return { ok: true, message: `Already sent to ${r.email} — check that inbox (and spam).` };
  await sendKeysEmail(env, r.email, [{ key: r.key, product: r.product }], origin);
  return { ok: true, message: `Sent to ${r.email}.` };
}

// /api/send-keys — the /keys page. The reply is identical whether or not the
// address has keys, so it can't be used to discover who bought what.
export async function emailKeysForAddress(env, rawEmail, origin) {
  const email = String(rawEmail || "").trim().toLowerCase();
  const generic = { ok: true, message: `If ${email} has purchases, its license keys are on their way there. Check that inbox (and spam) in a minute.` };
  if (!EMAIL.test(email)) return { ok: false, message: "Enter the email address you used at checkout." };
  if (!env.POLAR_ACCESS_TOKEN) return { ok: false, message: "Key delivery isn't configured yet (no Polar access token)." };
  if (!(await cooledDown(`email:${email}`))) return generic;

  const customers = await polar(env, `/v1/customers/?email=${encodeURIComponent(email)}&limit=100`);
  const err = scopeError(customers.status, "customers:read");
  if (err) return { ok: false, message: err.message };
  if (customers.status !== 200) return { ok: false, message: "Polar didn't answer. Try again in a minute." };

  const keys = [];
  for (const cust of customers.body.items || []) {
    if (String(cust.email || "").toLowerCase() !== email) continue;
    const found = await keysForCustomer(env, cust.id);
    if (found.error) return { ok: false, message: found.error.message };
    keys.push(...found.keys);
  }
  if (keys.length) await sendKeysEmail(env, email, keys, origin);
  return generic;
}


// ── Reclaim: give a computer back its own activation ────────────────────
//
// The problem: the app stores its activation ID in a local file. If that
// file is lost (app data deleted, app reinstalled, OS reinstalled), Polar
// still counts the activation, so the SAME computer is refused with
// "activation limit reached" — blocked by itself.
//
// The fix: when the app activates, it saves a hashed machine ID in the
// activation's metadata (meta.machine). On "limit reached", the app sends
// this Worker the key + its current machine hash. The Worker:
//   1. checks the key is real, granted, and for one of YOUR benefits
//      (POST /v1/customer-portal/license-keys/validate, no activation ID)
//   2. lists that key's activations       (GET /v1/license-keys/{id})
//   3. releases ONLY activations whose meta.machine equals the hash sent
//      (POST /v1/customer-portal/license-keys/deactivate)
// The app then activates again. A genuinely different computer has a
// different hash, so nothing is released and it still gets "another
// computer". A revoked key fails step 1, so it can't be reclaimed.
//
// Works the same on macOS, Windows and Linux: it only depends on the
// machine ID staying the same, which holds through app-data loss and app
// reinstalls everywhere, and through OS reinstalls on macOS (hardware ID).
// Windows and Linux generate a new machine ID on an OS reinstall, so that
// one case stays a support release.

const MACHINE_HASH = /^[0-9a-f]{64}$/;

async function polarPost(env, path, body) {
  const res = await fetch(`${env.POLAR_API_BASE.replace(/\/$/, "")}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
  let json = null;
  try { json = await res.json(); } catch { /* 204 or not JSON */ }
  return { status: res.status, body: json };
}

// Returns { state: "reclaimed", released }  — this computer's activation(s) released
//       | { state: "none" }                — no activation of this computer: really another one
//       | { state: "inactive" }            — key revoked / disabled / expired
//       | { state: "error", message }
export async function reclaim(env, key, machine) {
  key = String(key || "").trim();
  machine = String(machine || "").toLowerCase();
  if (!key || key.length > 200 || !MACHINE_HASH.test(machine)) return { state: "error", message: "bad request" };
  if (!env.POLAR_ACCESS_TOKEN || !env.POLAR_ORGANIZATION_ID) return { state: "error", message: "reclaim not configured" };

  const validated = await polarPost(env, "/v1/customer-portal/license-keys/validate", {
    key, organization_id: env.POLAR_ORGANIZATION_ID,
  });
  // 404 here, after the app was told "limit reached" (so the key exists):
  // the key is revoked, disabled or expired. Never reclaim those.
  if (validated.status === 404) return { state: "inactive" };
  if (validated.status !== 200) return { state: "error", message: `Polar answered ${validated.status}` };
  if (!benefitIds(env).includes(validated.body.benefit_id)) return { state: "none" };

  const lk = await polar(env, `/v1/license-keys/${validated.body.id}`);
  const err = scopeError(lk.status, "license_keys:read");
  if (err) return { state: "error", message: err.message };
  if (lk.status !== 200) return { state: "error", message: `Polar answered ${lk.status}` };

  const mine = (lk.body.activations || []).filter((a) => a.meta && String(a.meta.machine || "").toLowerCase() === machine);
  let released = 0;
  for (const a of mine) {
    const r = await polarPost(env, "/v1/customer-portal/license-keys/deactivate", {
      key, organization_id: env.POLAR_ORGANIZATION_ID, activation_id: a.id,
    });
    if (r.status === 204 || r.status === 404) released++;
  }
  console.log(`reclaim: key ****${key.slice(-6)} matched ${mine.length}, released ${released}`);
  return released ? { state: "reclaimed", released } : { state: "none" };
}

// ── Pages ───────────────────────────────────────────────────────────────

const STYLE = `<style>
:root{color-scheme:dark;--bg:#04060b;--panel2:#141c28;--line:#29364a;--text:#eef5fb;--muted:#98a8bc;--accent:#a8ff8b;--accent2:#67d8ff;--danger:#ff8d9b;--ok:#86f1ae}
*{box-sizing:border-box}html,body{margin:0;min-height:100%}
body{display:flex;align-items:center;justify-content:center;padding:22px;color:var(--text);font-family:Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;background:radial-gradient(circle at 85% -10%,rgba(38,92,143,.31),transparent 40%),radial-gradient(circle at 0% 55%,rgba(111,43,122,.22),transparent 42%),var(--bg)}
main{width:min(540px,100%);border:1px solid var(--line);background:linear-gradient(145deg,rgba(22,30,44,.98),rgba(7,10,16,.98));border-radius:18px;padding:26px}
.eyebrow{margin:0 0 8px;color:var(--accent);font-size:11px;font-weight:850;letter-spacing:.16em;text-transform:uppercase}
h1{margin:0 0 10px;font-size:26px;letter-spacing:-.02em}
p{color:var(--muted);line-height:1.6;font-size:14px;margin:0 0 14px}
code{display:block;overflow-wrap:anywhere;padding:12px;border-radius:9px;border:1px solid #3c4b63;background:var(--panel2);font:15px ui-monospace,SFMono-Regular,Menlo,monospace;user-select:all;margin:6px 0 12px}
input{width:100%;padding:11px 12px;border-radius:9px;border:1px solid #3c4b63;background:var(--panel2);color:var(--text);font:inherit;margin:0 0 12px}
input:focus{outline:none;border-color:var(--accent2)}
.row{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 14px}
button{border:1px solid #3c4b63;background:#1a2432;color:var(--text);border-radius:9px;padding:10px 14px;font:inherit;font-weight:700;cursor:pointer}
button.primary{border-color:#6885a9;background:linear-gradient(135deg,#225d73,#4f3475)}
.status{color:var(--accent2)}.error{color:var(--danger)}.ok{color:var(--ok)}
ol{color:var(--muted);font-size:14px;line-height:1.7;padding-left:20px;margin:0 0 14px}
a{color:var(--accent2)}[hidden]{display:none!important}
</style>`;

const THANKS_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Your license key</title>${STYLE}</head><body><main>
<p class="eyebrow">Thank you</p>
<h1 id="title">Getting your license key…</h1>
<p id="msg" class="status">Confirming your payment…</p>
<section id="ready" hidden>
<code id="key"></code>
<p><b style="color:var(--text)">Save it now</b> — pick at least one:</p>
<div class="row"><button id="copy" class="primary" type="button">Copy</button><button id="download" type="button">Download key file</button><button id="email" type="button">Email me this key</button></div>
<p id="saveMsg"></p>
<ol><li>Open the app.</li><li>Paste the key into the activation window and click <b>Activate</b>.</li><li>The key works on one computer at a time.</li></ol>
<p>Lose it later? Get it emailed to you any time at <a id="keysLink" href="/keys"></a>.</p>
</section>
</main>
<script>
const id = new URLSearchParams(location.search).get("checkout_id");
const $ = (x) => document.getElementById(x);
$("keysLink").textContent = location.origin + "/keys";
let product = "";
const started = Date.now();
async function tick() {
  let r;
  try { r = await (await fetch("/api/key?checkout_id=" + encodeURIComponent(id || ""))).json(); }
  catch { r = { state: "pending", message: "Reconnecting…" }; }
  if (r.state === "ready") {
    product = r.product;
    $("title").textContent = "Your license key for " + r.product;
    $("msg").className = ""; $("msg").textContent = "This is your key. You'll paste it into the app.";
    $("key").textContent = r.key; $("ready").hidden = false; return;
  }
  if (r.state === "error") { $("title").textContent = "We couldn't show your key"; $("msg").className = "error"; $("msg").textContent = r.message; return; }
  if (Date.now() - started > 120000) {
    $("title").textContent = "Your key is taking longer than usual";
    $("msg").className = "error"; $("msg").textContent = "Your payment went through. Refresh this page in a minute — this link keeps working.";
    return;
  }
  $("msg").textContent = r.message; setTimeout(tick, 2000);
}
function say(text, cls) { $("saveMsg").className = cls || ""; $("saveMsg").textContent = text; }
$("copy").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("key").textContent); say("Copied. Paste it somewhere safe, too.", "ok"); }
  catch { say("Couldn't copy automatically — select the key above and copy it.", "error"); }
});
$("download").addEventListener("click", () => {
  const text = [product + " — license key", "", $("key").textContent, "", "To activate: open the app, paste the key into the activation window, and click Activate.", "The key works on one computer at a time.", "", "Get it emailed to you again any time: " + location.origin + "/keys", ""].join("\\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  a.download = (product || "license").replace(/[^a-z0-9]+/gi, "-") + "-license-key.txt";
  a.click(); URL.revokeObjectURL(a.href);
  say("Saved to your Downloads folder.", "ok");
});
$("email").addEventListener("click", async () => {
  say("Sending…", "status");
  try {
    const r = await (await fetch("/api/email-key", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ checkout_id: id }) })).json();
    say(r.message, r.ok ? "ok" : "error");
  } catch { say("Couldn't send right now. Use Copy or Download.", "error"); }
});
tick();
</script></body></html>`;

const KEYS_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Get your license key</title>${STYLE}</head><body><main>
<p class="eyebrow">License keys</p>
<h1>Email me my license key</h1>
<p>Enter the email address you used when you bought. We'll email every license key bought with that address to it.</p>
<form id="f"><input id="addr" type="email" autocomplete="email" placeholder="name@example.com" required><div class="row"><button class="primary" type="submit" id="send">Email my keys</button></div></form>
<p id="msg" aria-live="polite"></p>
</main>
<script>
const $ = (x) => document.getElementById(x);
$("f").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("send").disabled = true; $("msg").className = "status"; $("msg").textContent = "Looking up your purchases…";
  try {
    const r = await (await fetch("/api/send-keys", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: $("addr").value }) })).json();
    $("msg").className = r.ok ? "ok" : "error"; $("msg").textContent = r.message;
  } catch { $("msg").className = "error"; $("msg").textContent = "Couldn't reach the server. Try again in a minute."; }
  $("send").disabled = false;
});
</script></body></html>`;

function page(html) {
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      // The key can be on these pages: never leak the URL (with its checkout
      // ID) to other sites, and don't allow embedding in other pages.
      "referrer-policy": "no-referrer",
      "x-frame-options": "DENY",
    },
  });
}

async function readJson(request) {
  try { return await request.json(); } catch { return {}; }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/api/key" && request.method === "GET") {
        const r = await lookupKey(env, url.searchParams.get("checkout_id"));
        delete r.email; // the browser doesn't need it
        return json(r);
      }
      if (url.pathname === "/api/email-key" && request.method === "POST") {
        const body = await readJson(request);
        return json(await emailCheckoutKey(env, body.checkout_id, url.origin));
      }
      if (url.pathname === "/api/reclaim" && request.method === "POST") {
        const body = await readJson(request);
        return json(await reclaim(env, body.key, body.machine));
      }
      if (url.pathname === "/api/send-keys" && request.method === "POST") {
        const body = await readJson(request);
        return json(await emailKeysForAddress(env, body.email, url.origin));
      }
    } catch (err) {
      console.error(err);
      if (url.pathname === "/api/key") return json({ state: "pending", message: "Waiting on Polar…" });
      if (url.pathname === "/api/reclaim") return json({ state: "error", message: "internal error" });
      return json({ ok: false, message: "Something went wrong sending the email. Try again in a minute." });
    }
    if (url.pathname === "/thanks") return page(THANKS_PAGE);
    if (url.pathname === "/" || url.pathname === "/keys") return page(KEYS_PAGE);
    return new Response("Not found", { status: 404 });
  },
};
