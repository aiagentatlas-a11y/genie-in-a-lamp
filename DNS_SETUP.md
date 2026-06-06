# Email setup for trythegenie.com

Two independent systems share one domain:

- **Zoho Mail** — the four human inboxes (read & reply).
- **Resend** — the app's automated mail (verification codes, confirmations).

Both must publish DNS records before anything works. Add these at your
registrar's DNS panel (Cloudflare, if you registered there). **Records marked
`<from dashboard>` are unique to your account — copy them verbatim; the values
below are the shape, not the literal string.**

---

## 1. Zoho Mail — inboxes

### Verify domain ownership
| Type | Host | Value |
|------|------|-------|
| TXT | `@` | `zoho-verification=<from Zoho dashboard>` |

### Mail delivery (MX)
**The hostname TLD depends on your account's data center** — `.com` (US/global),
`.in` (India), `.eu` (Europe), etc. Do NOT guess. Copy the exact three hosts
from **Admin Console → Domains → Email Configuration → MX**. Priorities and
Host are the same regardless of DC. Delete any old/other-provider MX first.

| Type | Host | Priority | Value (US DC shown — confirm yours) |
|------|------|----------|-------|
| MX | `@` | 10 | `mx.zoho.com`  *(or `mx.zoho.in` etc.)* |
| MX | `@` | 20 | `mx2.zoho.com` *(or `mx2.zoho.in`)* |
| MX | `@` | 50 | `mx3.zoho.com` *(or `mx3.zoho.in`)* |

### Zoho DKIM (sign outbound mail from the inboxes)
| Type | Host | Value |
|------|------|-------|
| TXT | `zmail._domainkey` | `<from Zoho dashboard>` |

### Mailboxes to create in Zoho (free plan = up to 5 users)
- `ryan@trythegenie.com` — CEO (you)
- `admin@trythegenie.com`
- `support@trythegenie.com`  ← app's Reply-To
- `tech@trythegenie.com`

---

## 2. Resend — app sending (codes & confirmations)

In the Resend dashboard, **Add Domain → `trythegenie.com`**. Resend generates
**three records**, all `<from dashboard>` — paste exactly:

| Type | Host (example) | Purpose |
|------|----------------|---------|
| MX   | `send` (e.g. `send.trythegenie.com`) | bounce/feedback handling |
| TXT  | `send` | Resend SPF for the sending subdomain |
| TXT or CNAME | `resend._domainkey` | Resend DKIM |

The app's `From` is `noreply@trythegenie.com` (set in `.env` as `EMAIL_FROM`).
Once Resend shows the domain **Verified**, paste the API key into `.env`
(`RESEND_API_KEY=`) and restart — the app switches from log-mode to live with
no code change.

---

## 3. SPF (root domain) — who may send *as* @trythegenie.com

Publish ONE merged SPF record on the root. Zoho needs `include:zoho.com`;
Resend's own sending uses its subdomain SPF above, so the root record covers
inbox-originated mail:

| Type | Host | Value |
|------|------|-------|
| TXT | `@` | `v=spf1 include:zoho.com ~all`  *(use `zoho.in` if your account is on the India DC — must match your MX TLD)* |

> Never publish two `v=spf1` records on the same host — merge includes into one.
> The Zoho SPF include must match your data center (same TLD as your MX hosts).

---

## 4. DMARC — policy + reporting

Start in monitor mode (`p=none`) so nothing legit gets blocked while DNS
propagates; tighten to `quarantine` then `reject` after a week of clean reports.

| Type | Host | Value |
|------|------|-------|
| TXT | `_dmarc` | `v=DMARC1; p=none; rua=mailto:admin@trythegenie.com; fo=1` |

---

## Verify it's working
After DNS propagates (minutes to a few hours):

```bash
dig +short MX trythegenie.com           # → mx.zoho.com, mx2..., mx3...
dig +short TXT trythegenie.com           # → v=spf1 include:zoho.com ~all
dig +short TXT _dmarc.trythegenie.com    # → v=DMARC1; p=none; ...
dig +short TXT resend._domainkey.trythegenie.com   # → Resend DKIM
```

Then send yourself a real verification code:
```bash
curl -X POST http://127.0.0.1:3000/verify/request \
  -H 'Content-Type: application/json' -d '{"email":"ryan@trythegenie.com"}'
```
It should land in the Zoho inbox, not spam. If it spams, recheck DKIM/SPF
alignment in the Resend dashboard.
