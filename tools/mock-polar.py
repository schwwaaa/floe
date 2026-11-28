#!/usr/bin/env python3
"""A tiny local stand-in for Polar's three public license endpoints.

It answers the way Polar's API docs say Polar answers, so the license code
can be exercised without the internet or a real purchase.

    python3 tools/mock-polar.py [benefit-id] [port] [trial-benefit-id]

Shared by the whole repo: the Electron package tests (npm test,
npm run test:electron) and the Tauri example (cargo test).

Endpoints: /activate, /validate, /deactivate (customer-portal paths).
A validate for an activation that was released answers 404 ResourceNotFound,
which is how real Polar answers for revoked keys too.

Keys it understands (each limited to 1 activation, like your benefit):
    GOOD-KEY, GOOD-KEY-2, GOOD-KEY-3 -> valid for <benefit-id>
    OTHER-PRODUCT-KEY     -> valid, but for a different benefit
    TRIAL-KEY, TRIAL-KEY-2 -> valid for <trial-benefit-id>, expire 14 days
                             after the mock first sees them (like a 14-day
                             trial bought then)
    anything else         -> 404 ResourceNotFound
Expired keys answer like Polar's server code: activate 403 "License key has
expired." (checked before the activation limit), validate 404
ResourceNotFound "License key has expired.".
Seller actions for tests: POST /mock/revoke and /mock/reinstate {"key": …};
/mock/expire {"key"} (expiry date moves to the past) and
/mock/set-expiry {"key", "expires_at": ISO string or null}.
Also: GET /v1/license-keys/{id} (activations with meta) and /api/reclaim
(same logic as the key-delivery Worker).

Only debug builds can be pointed at it (POLAR_API_BASE_OVERRIDE).
"""
import json
import sys
import uuid
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer

BENEFIT_ID = sys.argv[1] if len(sys.argv) > 1 else "11111111-1111-4111-8111-111111111111"
PORT = int(sys.argv[2]) if len(sys.argv) > 2 else 8787
TRIAL_BENEFIT_ID = sys.argv[3] if len(sys.argv) > 3 else "22222222-2222-4222-8222-222222222222"
TRIAL_KEYS = ("TRIAL-KEY", "TRIAL-KEY-2")
TRIAL_DAYS = 14
expires = {}              # key -> datetime (trial keys)
LIMIT = 1                 # activation limit per key, like your benefit
activations = {}          # activation_id -> key
meta = {}                 # activation_id -> {"label":…, "meta":{…}}
KEY_IDS = {}              # key -> license key id
revoked = set()           # keys revoked by the seller
dead = set()              # activations made invalid by a revoke (as real Polar
                          # showed: still counted toward the limit, but never
                          # valid again, even after the key is re-enabled)
VALID_KEYS = ("GOOD-KEY", "GOOD-KEY-2", "GOOD-KEY-3", "OTHER-PRODUCT-KEY") + TRIAL_KEYS


def key_id(key):
    return KEY_IDS.setdefault(key, str(uuid.uuid5(uuid.NAMESPACE_OID, key)))


def benefit_of(key):
    if key in TRIAL_KEYS:
        return TRIAL_BENEFIT_ID
    return BENEFIT_ID if key != "OTHER-PRODUCT-KEY" else "99999999-9999-4999-8999-999999999999"


def utcnow():
    return datetime.now(timezone.utc)


def expiry_of(key):
    """Trial keys get their expiry the first time the mock sees them."""
    if key not in TRIAL_KEYS:
        return None
    if key not in expires:
        expires[key] = utcnow() + timedelta(days=TRIAL_DAYS)
    return expires[key]


def is_expired(key):
    e = expiry_of(key)
    return e is not None and utcnow() >= e


def iso(dt):
    return None if dt is None else dt.isoformat().replace("+00:00", "Z")


def in_use(key):
    return sum(1 for k in activations.values() if k == key)


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path.startswith("/mock/count?key="):  # for tests
            key = self.path.split("=", 1)[1]
            return self.reply(200, {"activations": in_use(key)})
        # Seller API (needs your access token): license key with activations.
        if not (self.headers.get("Authorization") or "").startswith("Bearer "):
            return self.reply(401, {"error": "Unauthorized"})
        if self.path.startswith("/v1/license-keys/"):
            kid = self.path.rsplit("/", 1)[1]
            key = next((k for k, i in KEY_IDS.items() if i == kid), None)
            if key is None:
                return self.reply(404, {"error": "ResourceNotFound", "detail": "Not found"})
            acts = [{"id": a, "license_key_id": kid, **meta[a]} for a, k in activations.items() if k == key]
            return self.reply(200, {"id": kid, "key": key, "status": "revoked" if key in revoked else "granted", "activations": acts})
        self.reply(404, {"detail": "unknown path"})

    def reply(self, code, body=None):
        data = b"" if body is None else json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])) or b"{}")
        key = body.get("key", "")
        # Seller-side actions, for tests (stand-ins for the Polar dashboard).
        if self.path == "/mock/revoke":
            revoked.add(key)
            dead.update(a for a, k in activations.items() if k == key)
            return self.reply(204)
        if self.path == "/mock/reinstate":
            revoked.discard(key); return self.reply(204)
        if self.path == "/mock/expire":
            expires[key] = utcnow() - timedelta(seconds=1); return self.reply(204)
        if self.path == "/mock/set-expiry":
            v = body.get("expires_at")
            if v is None:
                expires[key] = None
            else:
                expires[key] = datetime.fromisoformat(v.replace("Z", "+00:00"))
            return self.reply(204)

        if self.path == "/v1/customer-portal/license-keys/activate":
            if key not in VALID_KEYS:
                return self.reply(404, {"error": "ResourceNotFound", "detail": "Not found"})
            # Polar checks expiry before the activation limit.
            if key not in revoked and is_expired(key):
                return self.reply(403, {"error": "NotPermitted", "detail": "License key has expired."})
            # Matches what production showed: a revoked key whose slot is
            # still held answers "activation limit already reached".
            if in_use(key) >= LIMIT:
                return self.reply(403, {"error": "NotPermitted", "detail": "License key activation limit already reached"})
            if key in revoked:
                return self.reply(404, {"error": "ResourceNotFound", "detail": "Not found"})
            act_id = str(uuid.uuid4())
            activations[act_id] = key
            meta[act_id] = {"label": body["label"], "meta": body.get("meta", {})}
            now = datetime.now(timezone.utc).isoformat()
            return self.reply(200, {
                "id": act_id, "license_key_id": str(uuid.uuid4()), "label": body["label"],
                "meta": body.get("meta", {}), "created_at": now, "modified_at": None,
                "license_key": {
                    "benefit_id": benefit_of(key),
                    "display_key": "****-" + key[-6:], "status": "granted", "limit_activations": LIMIT,
                    "expires_at": iso(expiry_of(key)),
                },
            })
        if self.path == "/v1/customer-portal/license-keys/validate":
            if key in VALID_KEYS and key not in revoked and is_expired(key):
                return self.reply(404, {"error": "ResourceNotFound", "detail": "License key has expired."})
            if key in VALID_KEYS and body.get("benefit_id") not in (None, benefit_of(key)):
                return self.reply(404, {"error": "ResourceNotFound", "detail": "License key does not match given benefit."})
            if body.get("activation_id") is None:  # validating the key itself
                if key not in VALID_KEYS or key in revoked:
                    return self.reply(404, {"error": "ResourceNotFound", "detail": "License key not found, revoked, disabled, or expired"})
                return self.reply(200, {"id": key_id(key), "key": key, "status": "granted", "benefit_id": benefit_of(key), "expires_at": iso(expiry_of(key))})
            act = body.get("activation_id")
            if key in revoked or act in dead or activations.get(act) != key:
                return self.reply(404, {"error": "ResourceNotFound", "detail": "License key not found, revoked, disabled, or expired"})
            return self.reply(200, {"key": key, "status": "granted", "benefit_id": benefit_of(key), "expires_at": iso(expiry_of(key))})
        if self.path == "/v1/customer-portal/license-keys/deactivate":
            if key in revoked or activations.get(body.get("activation_id")) != key:
                return self.reply(404, {"error": "ResourceNotFound", "detail": "Not found"})
            activations.pop(body["activation_id"])
            meta.pop(body["activation_id"], None)
            dead.discard(body["activation_id"])
            return self.reply(204)
        # Same logic as the key-delivery Worker's /api/reclaim, so the app's
        # tests run without the Worker.
        if self.path == "/api/reclaim":
            machine = body.get("machine", "")
            if key not in VALID_KEYS or key in revoked or is_expired(key):
                return self.reply(200, {"state": "inactive"})
            # The Worker's POLAR_BENEFIT_IDS lists the paid and trial benefits.
            if benefit_of(key) not in (BENEFIT_ID, TRIAL_BENEFIT_ID):
                return self.reply(200, {"state": "none"})
            mine = [a for a, k in activations.items() if k == key and meta[a]["meta"].get("machine") == machine]
            for a in mine:
                activations.pop(a); meta.pop(a, None); dead.discard(a)
            return self.reply(200, {"state": "reclaimed", "released": len(mine)} if mine else {"state": "none"})
        self.reply(404, {"detail": "unknown path"})

    def log_message(self, fmt, *args):
        sys.stderr.write("mock-polar: " + fmt % args + "\n")


if __name__ == "__main__":
    print(f"mock-polar listening on http://127.0.0.1:{PORT}  (benefit {BENEFIT_ID}, trial benefit {TRIAL_BENEFIT_ID})", flush=True)
    HTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
