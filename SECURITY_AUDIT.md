# Security Audit Report

**Project:** Short URL Cloudflare Worker (`go`)
**Original report:** 2025-10-30
**Revised:** 2026-11-28, after a second audit and the `security/audit-fixes` changes

> **2026-11-29, `tanstack-start` rebuild.** The admin UI is now a TanStack
> Start app (see README). Changes to the findings below: the admin key is no
> longer kept in `sessionStorage` (login sets a signed `HttpOnly; Secure;
> SameSite=Strict` session cookie, key derived from `ADMIN_KEY`); the
> server-rendered `/analytics/:code` page and `src/worker/pages.js` are gone
> (React escapes output; `/analytics/:code` redirects to the admin UI); the
> CSP for admin pages uses a per-request nonce instead of `'self'`-only
> scripts. The Bearer API, lockout, validation and privacy rules are
> unchanged and still covered by `test/worker.test.ts`.

This document replaces the 2025-10-30 report. That report said XSS was
mitigated, error messages were generic and SSRF was prevented. None of those
statements was accurate:

- **XSS was not mitigated.** HTTPS-only destination validation does not stop
  HTML injection. The analytics page put the raw `Referer` header into an
  `href` and printed hostnames, cities and other values unescaped (stored XSS
  that any unauthenticated visitor could plant by clicking a short link with
  a crafted Referer). The admin panel built its table with `innerHTML` from
  link data. The analytics page also printed `ADMIN_KEY` into its HTML.
- **Error messages were not generic.** 500 responses returned
  `details: error.message`, and the API 404 listed every endpoint.
- **SSRF was not "prevented"; it never applied.** The Worker never fetches
  destination URLs, so the private-IP blocklist was not SSRF protection (and
  it missed most private ranges, e.g. `172.17-31.x`, `127.0.0.2`, IPv6 ULA).

## Status summary

| # | Finding | Severity | Status |
|---|---------|----------|--------|
| 1 | Admin key committed in `wrangler.toml` `[vars]` (and in git history) | Critical | Fixed in code; **key rotation required** |
| 2 | Unauthenticated stored XSS via `Referer` on the analytics page | Critical | Fixed |
| 3 | Stored XSS in the admin panel via `innerHTML` | High | Fixed |
| 4 | Admin key in URLs (`?key=`, history, Referer, analytics rows) | High | Fixed; old rows purged by migration 002 |
| 5 | Permanent (301) redirects | Medium | Fixed (302 + `no-store`) |
| 6 | No CSP / framing / sniffing protection on admin pages | Medium | Fixed |
| 7 | Rate limiting raceable, failing open, shared `unknown` bucket | Medium | Fixed |
| 8 | Analytics stored full IP, lat/long, postal code, no retention | Medium | Fixed |
| 9 | Non-constant-time key comparison | Low | Fixed |
| 10 | Wildcard CORS | Low | Fixed (removed) |
| 11 | Verbose errors, endpoint listing on 404 | Low | Fixed |
| 12 | Timestamps stored as New York local time labelled UTC | Low | Fixed for new rows |
| 13 | Malformed Referer crashed analytics rendering | Low | Fixed |
| 14 | Outdated dependencies (wrangler <=4.60 command injection in `pages deploy`, vite, postcss) | Medium | Fixed; `npm audit`: 0 vulnerabilities |

## Details

### 1. Secrets

- `ADMIN_KEY` is no longer in `wrangler.toml`. It is a Wrangler secret:
  `npx wrangler secret put ADMIN_KEY`. Locally it lives in `.dev.vars`
  (gitignored; see `.dev.vars.example`).
- The Worker refuses admin access (503 `ADMIN_KEY_NOT_CONFIGURED`) unless the
  secret is set and at least 32 characters long.
- **The old key `5ecret-1lgin` is still in this repository's git history** (the
  repository is public), and the README in history shows the template's demo
  key `demo-admin-key-12345`. Removing them from the current files does not
  revoke them. Treat both as compromised: generate a new key and set it as a
  secret before deploying. Rewriting history is optional; rotation is not.

### 2-3. Cross-site scripting

- Every value interpolated into server-rendered HTML goes through
  `escapeHtml()` (`src/worker/security.js`): short code, destination, notes,
  country, region, city, user agent, AS organisation, colo, protocol, TLS
  version, bot category, counts and timestamps.
- A referer is rendered as a link only if it parses as `http:` or `https:`;
  anything else is shown as escaped text. Malformed referers no longer throw.
- The analytics page no longer contains the admin key ("Back to Admin" is a
  plain `/admin` link).
- The admin panel builds rows with `createElement`/`textContent`; there is no
  `innerHTML` in the admin script. Destination links are only created for
  http(s) URLs.
- Destinations are stored as `new URL(input).href`; short codes must match
  `^[A-Za-z0-9_-]{1,64}$` and `admin`, `api`, `analytics`, `health` are
  reserved.
- The React SPA renders referers and destinations as links only for http(s)
  URLs.

### 4. Key in URLs

- Authentication is only via `Authorization: Bearer <key>`. A `?key=` query
  parameter is ignored (401 `MISSING_ADMIN_KEY`).
- Both admin UIs keep the key in `sessionStorage`, strip any legacy `?key=`
  from the address bar with `history.replaceState`, and never add it back.
- Admin, analytics and API responses send `Referrer-Policy: no-referrer` and
  `Cache-Control: no-store`.
- Referers are now stored as origin + path only (no query string).
- Migration `002_purge_admin_key_referers.sql` deletes analytics rows whose
  referer contains `key=`. Copies in Cloudflare logs, browser history or
  backups are not affected, which is another reason to rotate the key.

### 5. Redirects

Short links and `/` answer `302 Found` with `Cache-Control: private, no-store`,
so browsers do not cache them, edits take effect at once and clicks are
counted.

### 6. Security headers

`/admin` and `/analytics/:code` have no inline scripts, styles or event
handlers; JS and CSS are served from `/admin/app.js`, `/admin/app.css` and
`/admin/analytics.js`. They send:

```
Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self';
  img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none';
  frame-ancestors 'none'
X-Content-Type-Options: nosniff
X-Frame-Options: DENY
Referrer-Policy: no-referrer
Cache-Control: no-store
```

JSON responses send `default-src 'none'; frame-ancestors 'none'` and the same
other headers.

### 7. Rate limiting

See [RATE_LIMITING.md](RATE_LIMITING.md). Summary: a Workers Rate Limiting
binding (30 requests / 60 s per IP on admin routes) plus a D1 failed-attempt
lockout (10 failures / 15 min, then a 60 min block) updated with one atomic
UPSERT. Both fail closed. Requests without `CF-Connecting-IP` are refused
instead of sharing an `unknown` bucket. A daily cron prunes old rows.

### 8. Analytics privacy

- Full IPs are never stored: a salted SHA-256 hash when the `IP_HASH_SALT`
  secret is set, otherwise the /24 (IPv4) or /48 (IPv6) network.
- Latitude, longitude and postal code are no longer collected; migration
  `003_analytics_privacy.sql` drops those columns, clears stored IPs and strips
  query strings from stored referers.
- A daily cron deletes analytics older than `ANALYTICS_RETENTION_DAYS`
  (default 90).
- Still collected: country, region, city, ASN and organisation, colo, HTTP/TLS
  version, bot category, device type, user agent (512 chars max), referer
  origin + path. Assess whether this needs a privacy notice where you operate.

### 9-13. Smaller fixes

- Key comparison hashes both values with SHA-256 and compares them with
  `crypto.subtle.timingSafeEqual`.
- No CORS headers are sent; the admin UI is same-origin. (`OPTIONS`
  requests to the API now require authentication like any other method.)
- 500 responses return `{ "error": "Internal server error", "errorCode": ... }`;
  details go to Worker logs. The API 404 is `{ "error": "Not found" }`.
- Destination validation is framed as hygiene, not SSRF protection. It
  requires `https:`, rejects embedded credentials, `localhost`, `*.local`,
  `*.internal`, loopback/private/link-local/CGNAT/multicast IPv4 and
  loopback/ULA/link-local/mapped IPv6 literals, and URLs over 2048 characters.
- Click analytics are written with `ctx.waitUntil` after the redirect is sent.
- Timestamps are stored as real UTC ISO 8601. Rows written before this change
  hold New York local time with a `Z` suffix (off by 4-5 hours); they are not
  rewritten and age out with the retention cron.

## What is still worth knowing

- **Single shared admin key.** There are no user accounts, roles or audit
  log of who changed what. Anyone with the key has full control.
- **Key in `sessionStorage`.** It is readable by script on the admin origin.
  The strict CSP and escaping make that hard to exploit, but serve the Worker
  on a hostname that hosts nothing else.
- **Open redirect by design.** Any admin-created link redirects anywhere
  HTTPS. Destinations are not checked against malware or phishing lists.
- **Short-code enumeration.** Codes are guessable by brute force (5-6
  characters by default). Do not put secrets in destination URLs.
- **SQL injection:** all queries use prepared statements with bound
  parameters (unchanged; this part of the original report was correct).

## Verification

`npm test` runs Vitest inside the Workers runtime (`@cloudflare/vitest-plugin`)
and covers: escaping with a malicious Referer and destination, Bearer auth,
rejection of `?key=`, lockout, 302 redirects, short-code validation, URL
normalisation, analytics privacy, UTC timestamps, CSP headers and the
retention cron.

## Owner actions

1. Generate a new key (`node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`)
   and set it: `npx wrangler secret put ADMIN_KEY`. Do not reuse `5ecret-1lgin`.
2. Set `npx wrangler secret put IP_HASH_SALT`.
3. Apply migrations: `npm run db:migrate:remote`.
4. Deploy the Worker: `npm run deploy`.
