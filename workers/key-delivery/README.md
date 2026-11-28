# Polar key delivery: buyers always get and keep their license key

## The problem it solves

In sandbox testing, Polar created the key for every purchase, but only the
organization's admin email ever received it. Other buyers got a receipt
without the key, and Polar's customer portal never showed it. This project
gives every buyer their key, and a way to get it back any time, without
depending on Polar's emails or portal.

## What the buyer gets

**1. Right after paying: `/thanks`**
Polar sends the buyer here automatically. The page shows the full key, plus
three ways to keep it:

- **Copy**
- **Download key file**: a `.txt` file with the key, activation steps and
  the recovery link
- **Email me this key**: sent to the email used at checkout, from *your*
  address

It also tells them where to get the key again later.

**2. Any time later: `/keys` ("Email me my license key")**
The buyer types the email they bought with. Every key bought with that
address is emailed to it. The page never shows keys itself, and it gives the
same reply whether or not the address bought anything. So typing someone
else's email reveals nothing, and their keys only ever go to their own inbox.
Each address can request at most one email per 10 minutes, so nobody can
flood an inbox.

**3. For the app: `/api/reclaim`**
If an app's license file is lost (app data deleted, app or OS reinstalled),
the same computer gets refused with "activation limit reached" by its own
old activation. The app then asks this Worker to release activations on
that key whose stored machine ID matches the computer asking. Activations
belonging to other computers are never touched, and revoked keys are never
reclaimed. The app retries and activates. This needs no email. The app's
`LICENSING.md` (section "Reclaim") explains the app side.

**Email is optional.** Without a verified domain, leave `MAIL_FROM` as the
placeholder and press Return at the Resend prompt in `deploy.sh`. The pages
and reclaim work; only the two email features are off.

## How it works

```
Buyer pays on Polar checkout
   │  Polar redirects the buyer's browser to:
   ▼
/thanks?checkout_id=<id> ──► Worker asks Polar (with YOUR secret token):
                               checkout → customer → their key grant → full key
                             ──► page shows key · Copy · Download · Email me

/keys  (email typed in)  ──► Worker asks Polar:
                               customers with that exact email → their keys
                             ──► Worker emails the keys to THAT address (Resend)
```

Concepts worth knowing:

- **Why a server at all?** Looking up keys needs your Polar access token,
  and sending email needs your Resend key. Anything in a web page or in the
  app can be read by anyone, so both secrets live on a server. A Cloudflare
  Worker is a tiny server that's free at this scale: one file, `src/worker.js`.
- **Why your own email (Resend)?** Your emails behave the same in the
  sandbox and in production, for any address. Polar's sandbox doesn't.
- **Why the page "prepares" the key.** Polar creates the key a few seconds
  after payment. The page asks again every 2 seconds, for up to 2 minutes.
- **Who can see a key on screen.** Only someone with the checkout ID. Polar
  puts it in the buyer's own browser address after payment, and it's a random
  UUID that can't be guessed. The pages also tell the browser never to pass
  their address on to other sites, and never to be embedded elsewhere.
- **Several apps, one service.** Put every app's License Key benefit ID in
  `POLAR_BENEFIT_IDS`, separated by commas. `/keys` emails all of a buyer's
  keys, each labelled with its benefit's name.

## Files

| File | What it is |
|---|---|
| `src/worker.js` | Everything: the lookups, the email sending, both pages. |
| `config.env.example` | Settings template: copy to `config.env` and fill in. Nothing secret. |
| `deploy.sh` | Publishes to Cloudflare with plain `curl`. Asks for the secrets once and keeps them in `secrets.env` on your Mac. |
| `test/run.mjs` | End-to-end test against local stand-ins for Polar and Resend. |

---

## Setup — every step

Every step says where it happens:
- **Terminal**: the regular Mac Terminal app
- **Browser**: any web browser
- **Editor**: any text editor (TextEdit in plain-text mode, VS Code, …)

You need three accounts: **Polar** (you have it), **Resend** (sends the
emails) and **Cloudflare** (hosts the pages). Resend and Cloudflare are free
at this scale.

---

### Part 1: A domain to send email from

#### Why you can't send from schwwaaa@gmail.com

Email services only let you send *as* a domain you can prove you own. You
prove it by adding records to that domain's DNS settings. `gmail.com` is
Google's domain, so neither Resend nor any other service can send "from"
`@gmail.com`. Gmail would also flag such mail as forged and bounce it or
put it in spam.

#### What you do instead (the standard setup)

- **From:** an address on a domain *you* own, e.g.
  `keys@mail.yourdomain.com`. This address **doesn't need a real mailbox**.
  Resend only sends as it; nothing is ever stored there. So you don't need
  Google Workspace or any paid email plan.
- **Reply-To:** `schwwaaa@gmail.com`. When a customer clicks Reply on a key
  email, their mail client sends it to your Gmail. This is set by `REPLY_TO`
  in `config.env`.

**Why a subdomain (`mail.yourdomain.com`) instead of `yourdomain.com`?**
It keeps this automated email separate from any other email on the main
domain. If something ever went wrong with the automated mail, your main
domain's reputation isn't affected, and the records you add can't clash
with existing ones. The subdomain doesn't have to exist anywhere else. It
exists only through the records you add below.

#### 1.1 Browser: create the Resend account

Go to **resend.com** and sign up. Use your Gmail as the login if you like.

#### 1.2 Browser: add the domain in Resend

1. In Resend's left sidebar, click **Domains**.
2. Click **Add Domain**.
3. In the name field, type the sending subdomain, e.g.
   `mail.yourdomain.com` (your real domain, with `mail.` in front).
4. **Region:** leave the default (e.g. North Virginia / us-east-1). It only
   affects which data center sends the mail.
5. Click **Add**.

Resend now shows a table of **DNS records**: usually 3 or 4 rows, each
with a **Type**, a **Name** (sometimes "Host"), a **Value** (sometimes
"Content"), and for one row a **Priority**. Leave this page open. You'll
copy from it in 1.3.

What the records are for (so you know what you're pasting):

| Type | Name looks like | What it proves |
|---|---|---|
| **TXT** | `resend._domainkey.mail` | **DKIM**: a public key. Resend signs each email with the matching private key, and receiving mail servers check the signature against this record. That proves the mail really came from you. |
| **MX** | `send.mail` | Where bounce notices for this sender go (back to Resend, so it can tell you about failed deliveries). Doesn't affect your normal email. |
| **TXT** | `send.mail` | **SPF**: lists which servers may send for this name (Resend's). |
| **TXT** *(optional)* | `_dmarc` / `_dmarc.mail` | **DMARC**: tells mailbox providers what to do with mail that fails the checks above. Recommended. |

**Always copy the exact values from your Resend screen.** The DKIM value is
unique to your account.

#### 1.3 Browser: add the records at your DNS provider

Your **DNS provider** is wherever your domain's DNS is managed. Usually
that's where you bought the domain (GoDaddy, Namecheap, Squarespace/Google
Domains, Porkbun, …), unless you moved DNS to Cloudflare. Log in there, open
the domain, and find the page called **DNS**, **DNS records**, **Manage
DNS** or **Advanced DNS**.

For **each row** in Resend's table:

1. Click **Add record** (or **Add new record**).
2. **Type:** choose the same type (TXT or MX).
3. **Name / Host:** copy Resend's Name. **The one thing that trips people
   up:** most providers automatically add your domain to the end of the
   name. If Resend shows `resend._domainkey.mail.yourdomain.com`, type only
   `resend._domainkey.mail`. If Resend already shows the short form, use it
   as-is. After saving, the record list should show the full name exactly
   once, with no `yourdomain.com.yourdomain.com`.
4. **Value / Content / Points to:** paste Resend's Value exactly, with no
   extra spaces. For the long DKIM value, use Resend's copy button.
5. **Priority** (MX row only): type the number Resend shows (normally `10`).
6. **TTL:** leave at the default / Auto.
7. **If your DNS is on Cloudflare:** TXT and MX records have no orange
   cloud, so there's nothing to change. If you ever see a **Proxy status**
   toggle on these, set it to **DNS only** (grey).
8. Click **Save**.

Repeat until every row from Resend's table exists at your provider.

#### 1.4 Browser: verify

Back on Resend's domain page, click **Verify DNS Records** (or **Verify**).
Each row's status goes from *Pending* to *Verified*. That's often a few
minutes; DNS changes can occasionally take a few hours to spread.

If a row stays *Pending* or shows *Failed* after an hour, the usual cause
is the name in 1.3, step 3: the domain added twice, or missing the `.mail`
part. Compare the full name your provider shows with Resend's, character
for character.

**Want to see emails work before the domain is verified?** Temporarily set
`MAIL_FROM="Keys <onboarding@resend.dev>"` in `config.env` (Part 4). Resend
then delivers **only to the email you log into Resend with**, which is
enough to test with your own address.

#### 1.5 Browser: create the Resend API key

1. In Resend's sidebar, click **API Keys** → **Create API Key**.
2. **Name:** `polar-key-delivery`.
3. **Permission:** **Sending access**. If it asks for a domain, choose
   yours. Sending access can only send email, so if the key ever leaked it
   couldn't read anything or change your account.
4. Click **Add / Create**, then **copy the key** (starts with `re_`).
   Resend shows it **only once**. Keep it in your clipboard or password
   manager for Part 5. **Don't paste it into chat or any file**:
   `deploy.sh` will ask for it.

---

### Part 2: Polar access token (sandbox)

#### 2.1 Browser

1. Go to **sandbox.polar.sh** → your organization → **Settings**.
2. Find the **Organization Access Tokens** section and create a token.
3. **Scopes:** tick exactly these four. They're all read-only, so the
   token can look up keys but not change anything:
   - `checkouts:read`
   - `customers:read`
   - `benefits:read`
   - `license_keys:read`
4. Create it and **copy the token** (starts with `polar_oat_`). Polar
   usually shows it only once.

---

### Part 3: Cloudflare account, API token and account ID

#### 3.1 Browser: account and workers.dev name

1. Sign up at **dash.cloudflare.com**. Free plan.
2. In the left sidebar, open **Workers & Pages** (under *Compute*). The first
   time, Cloudflare asks you to choose a **workers.dev subdomain**, e.g.
   `schwwaaa`. That becomes part of your page address:
   `https://polar-key-delivery.schwwaaa.workers.dev`. Pick one and confirm.

#### 3.2 Browser: Cloudflare API token

This lets `deploy.sh` publish the Worker for you.

1. Top-right profile icon → **My Profile** → **API Tokens**.
2. Click **Create Token**.
3. Next to the **Edit Cloudflare Workers** template, click **Use template**.
4. **Account Resources:** *Include* → your account.
   **Zone Resources:** *Include* → *All zones* (the template requires a
   choice; nothing here touches your domains).
5. **Continue to summary** → **Create Token** → **copy the token**. It's
   shown only once.

#### 3.3 Browser: account ID

With any Cloudflare dashboard page open, look at the browser's address
bar: `dash.cloudflare.com/`**`<a 32-character code>`**`/...`. That code is
your **account ID**. It's not secret, so copy it for Part 4.

---

### Part 4: Fill in the settings

#### 4.1 Terminal: go into the project folder (use your path)

```
cd ~/Projects/polar-license/workers/key-delivery
```

#### 4.2 Terminal: create your settings file from the template

```
cp config.env.example config.env
```

Expected: no output.

#### 4.3 Editor: open `config.env` and fill in each line

| Line | What to put |
|---|---|
| `CF_ACCOUNT_ID` | The account ID from 3.3 |
| `POLAR_ORGANIZATION_ID` | Your Polar organization ID (Polar → Settings → General). Same one as in the app's `license_config.rs` |
| `WORKER_NAME` | Leave as `polar-key-delivery` (or any name: it becomes part of the address) |
| `POLAR_API_BASE` | Leave as sandbox for now |
| `POLAR_BENEFIT_IDS` | Your sandbox License Key benefit ID (same one as in the app's `license_config.rs`) |
| `MAIL_FROM` | e.g. `"Junkpile <keys@mail.yourdomain.com>"`: the name buyers see, then the address on your verified domain. **No domain yet? Leave the placeholder; email stays off.** |
| `REPLY_TO` | `"schwwaaa@gmail.com"`: replies go here |

Keep the double quotes. Save.

#### 4.4 Terminal: optional local test (checks the code on your Mac; nothing goes online)

```
node test/run.mjs
```

Expected: 17 lines starting `PASS`, a sample key email, then `ALL PASSED`.

---

### Part 5: Publish

#### 5.1 Terminal: make the script runnable (only needed once)

```
chmod +x deploy.sh
```

Expected: no output.

#### 5.2 Terminal: publish

```
./deploy.sh
```

The first time, it asks for three secrets. **Typing is hidden**, so nothing
appears on screen while you paste. Paste and press Return for each:

1. the Cloudflare API token (3.2)
2. the Polar access token (2.1)
3. the Resend API key (1.5). **No domain yet? Just press Return** to skip; email stays off.

They're saved in `secrets.env` in this folder, readable only by your Mac
user, and sent only to Cloudflare, which stores them encrypted. Later runs
reuse them. To change them: `./deploy.sh --reset-secrets`.

**Expected output:**

```
1/5  Reading config.env
2/5  Secrets
3/5  Uploading src/worker.js to Cloudflare
     Uploaded.
4/5  Turning on the workers.dev address
     On.
5/5  Done
     After-payment page:  https://polar-key-delivery.<you>.workers.dev/thanks
     Get-my-key page:     https://polar-key-delivery.<you>.workers.dev/keys

     Polar → your product's checkout link → Success URL — paste exactly:
     https://polar-key-delivery.<you>.workers.dev/thanks?checkout_id={CHECKOUT_ID}

     Checking the pages load...
     https://polar-key-delivery.<you>.workers.dev/keys answers — live.
```

**Copy two lines:** the **Success URL** (for Part 6), and the **App reclaim
address** (paste it into the app's `license_config.rs` as `reclaim_url`).

If it stops with `ERROR:`, the message says what to fix. The common ones:
a wrong account ID, a token made without the *Edit Cloudflare Workers*
template, or a `PASTE-…` placeholder left in `config.env`.

**Whenever you change `config.env` or the code, run `./deploy.sh` again.**
It replaces the live version.

---

### Part 6: Point Polar's checkout at it

#### 6.1 Browser

In the **sandbox** dashboard, open your product's **checkout link**
settings. In **Success URL**, paste the line from 5.2:

```
https://polar-key-delivery.<you>.workers.dev/thanks?checkout_id={CHECKOUT_ID}
```

`{CHECKOUT_ID}` stays exactly as typed, curly brackets included. Polar
swaps it for the real checkout ID at the moment it sends the buyer to your
page. Save.

---

### Part 7: Test exactly as a customer would

#### 7.1 Browser, private or incognito window

Open the product's checkout link. Buy with an email address you can read
that **isn't** your Polar admin email, so you're testing as a real
customer. Pay with **4242 4242 4242 4242** (any future expiry, any CVC).

Expected:

1. After paying, Polar sends you to your page: *"Getting your license
   key… Preparing your key…"*.
2. Within a few seconds: the full key, with **Copy**, **Download key
   file**, **Email me this key**.

#### 7.2 Click "Download key file"

Expected: a `…-license-key.txt` file in Downloads with the key, the
activation steps, and your `/keys` link.

#### 7.3 Click "Email me this key"

Expected: *"Sent to <that email>."*. The email arrives from your
`MAIL_FROM` address with the key. Click **Reply** in your mail app: the
To: field shows `schwwaaa@gmail.com`.

#### 7.4 Browser: open your `/keys` address

Enter the same email and click **Email my keys**. Expected: *"If … has
purchases, its license keys are on their way…"*, and another email listing
every key for that address. A second request within 10 minutes sends
nothing; that's the anti-flood limit.

#### 7.5 Terminal: in the app's folder, launch the app

```
npm run dev:metal
```

Paste the key into the popup and click **Activate**. Expected: the
renderer window opens.

---

### If something doesn't work

| What you see | Cause | Fix |
|---|---|---|
| "…needs the checkouts:read scope" (or customers / benefits / license_keys) | Polar token missing that scope | New token with all four scopes (2.1), then `./deploy.sh --reset-secrets` |
| "…Polar rejected the access token…" | The token is mistyped, expired or deleted, or it was made in the other Polar (sandbox vs production) than `POLAR_API_BASE` in `config.env` | Check `POLAR_API_BASE`; if it matches, make a new token with all four scopes (2.1), then `./deploy.sh --reset-secrets` |
| "Key delivery isn't configured yet" | No Polar token uploaded | `./deploy.sh --reset-secrets` |
| "Something went wrong sending the email" | Resend key wrong, or `MAIL_FROM` domain not verified yet | Check Resend → Domains shows *Verified*; re-enter the key with `./deploy.sh --reset-secrets` |
| "Sent" / "on their way" but no email | Domain not verified, or (for `/keys`) no keys for that exact email | Resend → **Emails** (sidebar) lists every send with its delivery status |
| Stuck on "Preparing your key…" for 2 minutes | Benefit ID in `config.env` doesn't match the product's License Key benefit | Fix `POLAR_BENEFIT_IDS`, run `./deploy.sh` |
| "That checkout wasn't found" | Sandbox checkout with production settings, or the reverse | Check `POLAR_API_BASE` in `config.env` |

To see the Worker's own error messages, open **Browser:** Cloudflare
dashboard → **Workers & Pages** → `polar-key-delivery` → **Logs**.

---

## Going live (production)

1. **Browser.** In **production** Polar (polar.sh), create an Organization
   Access Token with the same four scopes, and note your **production**
   License Key benefit ID.
2. **Editor.** In `config.env`: `POLAR_API_BASE="https://api.polar.sh"` and
   `POLAR_BENEFIT_IDS` = the production benefit ID.
3. **Terminal.** `./deploy.sh --reset-secrets`. Paste the same Cloudflare
   token, the **production** Polar token, and the same Resend key.
4. **Browser.** On the production product's checkout link, set the Success
   URL that `deploy.sh` printed.

To keep a sandbox copy running too, make a second folder copy with its
own `config.env` and a different `WORKER_NAME` (e.g.
`polar-key-delivery-sandbox`), and deploy that separately.

## What it doesn't cover

- **A buyer who no longer has access to their purchase email.** They write
  to you (replies reach your Gmail), and you can see their key in the Polar
  seller dashboard.
