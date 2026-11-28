// End-to-end test of the key-delivery worker against local stand-ins for
// Polar's API and Resend's email API. Run:  npm test
import http from "node:http";
import worker, { lookupKey, emailCheckoutKey, emailKeysForAddress, reclaim } from "../src/worker.js";

const TOKEN = "polar_oat_test";
const BENEFIT = "11111111-1111-4111-8111-111111111111";
const OTHER_BENEFIT = "22222222-2222-4222-8222-222222222222";
const CUSTOMER = "33333333-3333-4333-8333-333333333333";
const PAID = "44444444-4444-4444-8444-444444444444";
const FAILED = "55555555-5555-4555-8555-555555555555";
const LICENSE_KEY_ID = "66666666-6666-4666-8666-666666666666";
const BUYER = "buyer@example.com";
const KEY = "1C285B2D-6CE6-4BC7-B8BE-ADB6A7E304DA";
const GRANT_DELAY_MS = 1500;
const paidAt = Date.now();
const sentEmails = [];
const ORG = "00000000-0000-4000-8000-000000000000";
const MINE = "a".repeat(64), OTHER = "b".repeat(64);
// Reclaim test data: one key, two activations (this computer + another one).
const RK = "RECLAIM-KEY", RK_ID = "88888888-8888-4888-8888-888888888888";
let rkActivations = [
  { id: "act-mine", label: "Studio-Mac", meta: { machine: MINE } },
  { id: "act-other", label: "Show-Laptop", meta: { machine: OTHER } },
];
const released = [];

const polarMock = http.createServer(async (req, res) => {
  const send = (code, body) => { res.writeHead(code, { "content-type": "application/json" }); res.end(body === undefined ? "" : JSON.stringify(body)); };
  const url = new URL(req.url, "http://x");
  // Public customer-portal endpoints (no token).
  if (req.method === "POST") {
    let d = ""; for await (const c of req) d += c;
    const b = JSON.parse(d || "{}");
    if (url.pathname === "/v1/customer-portal/license-keys/validate") {
      if (b.organization_id !== ORG) return send(404, { error: "ResourceNotFound" });
      if (b.key === RK) return send(200, { id: RK_ID, key: RK, status: "granted", benefit_id: BENEFIT });
      if (b.key === "OTHER-APP-KEY") return send(200, { id: "x", key: b.key, status: "granted", benefit_id: OTHER_BENEFIT + "-not-mine" });
      return send(404, { error: "ResourceNotFound", detail: "License key not found, revoked, disabled, or expired" });
    }
    if (url.pathname === "/v1/customer-portal/license-keys/deactivate") {
      const before = rkActivations.length;
      rkActivations = rkActivations.filter((a) => a.id !== b.activation_id);
      if (rkActivations.length === before) return send(404, { error: "ResourceNotFound" });
      released.push(b.activation_id);
      return send(204);
    }
    return send(404, {});
  }
  if (req.headers.authorization === "Bearer polar_oat_noscope") return send(403, { error: "insufficient_scope" });
  if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: "Unauthorized" });
  if (url.pathname === `/v1/license-keys/${RK_ID}`) return send(200, { id: RK_ID, key: RK, activations: rkActivations });
  let m;
  if ((m = url.pathname.match(/^\/v1\/checkouts\/(.+)$/))) {
    if (m[1] === PAID) return send(200, { id: PAID, status: "succeeded", customer_id: CUSTOMER, customer_email: BUYER, product: { name: "Voxel Feedback Volume", benefits: [{ id: BENEFIT }] }, products: [] });
    if (m[1] === FAILED) return send(200, { id: FAILED, status: "failed", customer_id: null, product: null, products: [] });
    return send(404, { error: "ResourceNotFound", detail: "Not found" });
  }
  if (url.pathname === "/v1/customers/") {
    const items = url.searchParams.get("email") === BUYER ? [{ id: CUSTOMER, email: BUYER }] : [];
    return send(200, { items, pagination: { total_count: items.length, max_page: 1 } });
  }
  if ((m = url.pathname.match(/^\/v1\/benefits\/(.+)\/grants$/))) {
    const ready = Date.now() - paidAt > GRANT_DELAY_MS;
    const items = m[1] === BENEFIT && ready && url.searchParams.get("customer_id") === CUSTOMER
      ? [{ is_granted: true, granted_at: new Date().toISOString(), benefit: { description: "Voxel Feedback Volume license" }, properties: { license_key_id: LICENSE_KEY_ID } }]
      : [];
    return send(200, { items, pagination: { total_count: items.length, max_page: 1 } });
  }
  if (url.pathname === `/v1/license-keys/${LICENSE_KEY_ID}`) return send(200, { id: LICENSE_KEY_ID, key: KEY, display_key: "****-E304DA", status: "granted" });
  send(404, { detail: "unknown path" });
});

const resendMock = http.createServer((req, res) => {
  let data = "";
  req.on("data", (c) => (data += c));
  req.on("end", () => {
    if (req.url !== "/emails" || req.headers.authorization !== "Bearer re_test") { res.writeHead(401); return res.end("{}"); }
    sentEmails.push(JSON.parse(data));
    res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ id: "email_1" }));
  });
});

await new Promise((r) => polarMock.listen(8788, r));
await new Promise((r) => resendMock.listen(8790, r));

const env = {
  POLAR_API_BASE: "http://127.0.0.1:8788", POLAR_ACCESS_TOKEN: TOKEN, POLAR_ORGANIZATION_ID: ORG, POLAR_BENEFIT_IDS: `${OTHER_BENEFIT}, ${BENEFIT}`,
  RESEND_API_BASE: "http://127.0.0.1:8790", RESEND_API_KEY: "re_test", MAIL_FROM: "Junkpile <keys@example.com>", REPLY_TO: "owner@gmail.com",
};
const ORIGIN = "https://polar-key-delivery.example.workers.dev";
let failures = 0;
const check = (name, ok, got) => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  got: " + JSON.stringify(got)}`); if (!ok) failures++; };

// ── /thanks lookups ──
let r = await lookupKey(env, "not-a-uuid");
check("rejects a missing/garbled checkout ID", r.state === "error", r);
r = await lookupKey(env, "77777777-7777-4777-8777-777777777777");
check("unknown checkout → clear error", r.state === "error" && r.message.includes("wasn't found"), r);
r = await lookupKey(env, FAILED);
check("failed payment → no key, clear error", r.state === "error" && r.message.includes("failed"), r);
r = await lookupKey({ ...env, POLAR_ACCESS_TOKEN: "polar_oat_wrong" }, PAID);
check("rejected token (401) → says the token was rejected", r.state === "error" && r.message.includes("rejected the access token"), r);
r = await lookupKey({ ...env, POLAR_ACCESS_TOKEN: "polar_oat_noscope" }, PAID);
check("token missing a scope (403) → names the scope", r.state === "error" && r.message.includes("checkouts:read"), r);
r = await lookupKey(env, PAID);
check("right after payment → 'Preparing your key…'", r.state === "pending", r);

// /keys before the key exists: sends nothing, same reply as always
r = await emailKeysForAddress(env, BUYER, ORIGIN);
check("/keys before key exists → generic reply, no email", r.ok && sentEmails.length === 0, { r, sentEmails });

await new Promise((res) => setTimeout(res, GRANT_DELAY_MS + 200));
r = await lookupKey(env, PAID);
check("once Polar grants it → full key", r.state === "ready" && r.key === KEY && r.product === "Voxel Feedback Volume", r);

const api = await (await worker.fetch(new Request(`${ORIGIN}/api/key?checkout_id=${PAID}`), env)).json();
check("/api/key gives the browser the key but NOT the buyer's email", api.state === "ready" && api.key === KEY && !("email" in api), api);

// ── "Email me this key" ──
r = await emailCheckoutKey(env, PAID, ORIGIN);
const e1 = sentEmails.at(-1);
check("'Email me this key' → sent to the checkout's email, replies go to REPLY_TO", r.ok && e1 && e1.to[0] === BUYER && e1.reply_to === "owner@gmail.com" && e1.text.includes(KEY) && e1.text.includes(`${ORIGIN}/keys`), { r, e1 });

// ── /keys ──
const before = sentEmails.length;
r = await emailKeysForAddress(env, "  Buyer@Example.com ", ORIGIN);
const e2 = sentEmails.at(-1);
check("/keys with the purchase email → keys emailed to that address", r.ok && sentEmails.length === before + 1 && e2.to[0] === BUYER && e2.text.includes(KEY) && e2.html.includes(KEY), { r, e2 });

const before2 = sentEmails.length;
const unknown = await emailKeysForAddress(env, "stranger@example.com", ORIGIN);
check("/keys with an unknown email → same reply, nothing sent", unknown.ok && sentEmails.length === before2 && unknown.message.startsWith("If stranger@example.com has purchases"), unknown);

r = await emailKeysForAddress(env, "not an email", ORIGIN);
check("/keys rejects a non-email", !r.ok, r);

r = await emailKeysForAddress({ ...env, RESEND_API_KEY: "" }, BUYER, ORIGIN).catch((e) => ({ thrown: e.message }));
check("missing Resend key → reported, not silent", r.thrown && r.thrown.includes("RESEND_API_KEY"), r);

const viaRoute = await (await worker.fetch(new Request(`${ORIGIN}/api/send-keys`, { method: "POST", body: JSON.stringify({ email: BUYER }), headers: { "content-type": "application/json" } }), env)).json();
check("/api/send-keys route works", viaRoute.ok, viaRoute);

// ── /api/reclaim ──
r = await reclaim(env, RK, "not-a-hash");
check("reclaim rejects a malformed machine hash", r.state === "error", r);
r = await reclaim(env, "REVOKED-OR-UNKNOWN", MINE);
check("reclaim: revoked/unknown key → 'inactive', nothing released", r.state === "inactive" && released.length === 0, r);
r = await reclaim(env, "OTHER-APP-KEY", MINE);
check("reclaim: key for a benefit not in POLAR_BENEFIT_IDS → nothing released", r.state === "none" && released.length === 0, r);
r = await reclaim(env, RK, "c".repeat(64));
check("reclaim: a computer with no activation on this key → 'none', nothing released", r.state === "none" && released.length === 0, r);
r = await reclaim(env, RK, MINE.toUpperCase());
check("reclaim: this computer → releases ONLY its own activation", r.state === "reclaimed" && released.join() === "act-mine" && rkActivations.map((a) => a.id).join() === "act-other", { r, released, rkActivations });
r = await reclaim({ ...env, POLAR_ACCESS_TOKEN: "polar_oat_wrong" }, RK, OTHER);
check("reclaim: rejected token (401) → says so, releases nothing", r.state === "error" && r.message.includes("rejected the access token") && rkActivations.length === 1, r);
r = await reclaim({ ...env, POLAR_ACCESS_TOKEN: "polar_oat_noscope" }, RK, OTHER);
check("reclaim: token missing a scope (403) → names the scope, releases nothing", r.state === "error" && r.message.includes("license_keys:read") && rkActivations.length === 1, r);
const viaReclaimRoute = await (await worker.fetch(new Request(`${ORIGIN}/api/reclaim`, { method: "POST", body: JSON.stringify({ key: RK, machine: "d".repeat(64) }), headers: { "content-type": "application/json" } }), env)).json();
check("/api/reclaim route works", viaReclaimRoute.state === "none", viaReclaimRoute);

// ── pages ──
for (const path of ["/thanks?checkout_id=" + PAID, "/keys", "/"]) {
  const pg = await worker.fetch(new Request(ORIGIN + path), env);
  check(`page ${path.split("?")[0]} served with no-referrer + no framing`, pg.status === 200 && pg.headers.get("referrer-policy") === "no-referrer" && pg.headers.get("x-frame-options") === "DENY", pg.status);
}

console.log("\nLast email sent:\n  to:", e2.to[0], "\n  subject:", e2.subject, "\n" + e2.text.split("\n").map((l) => "  | " + l).join("\n"));
polarMock.close(); resendMock.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);
