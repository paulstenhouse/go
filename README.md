# go: short links with an admin panel

Short-link service on one Cloudflare Worker: D1 for links and click analytics,
and a TanStack Start admin UI built with the Kardoe design system
(`@kardoe/ui`). Live on go.kardoe.com and go.liveroomapp.com.

## How a request is handled

`src/server.ts` is the Worker entry. It hands everything to
`src/worker/app.ts`, which answers most requests itself and only passes the
admin UI to TanStack Start:

| Path | Handled by |
| --- | --- |
| `/` | 302 to `DEFAULT_REDIRECT` |
| `/:code` | D1 lookup (case-sensitive), 302 to the destination, click recorded with `ctx.waitUntil`; unknown code: 404 text |
| `/health` | `OK` |
| `/api/admin/*` | Bearer-token JSON API for scripts |
| `/api/session`, `/api/session/logout` | Admin login and logout (session cookie) |
| `/analytics/:code` | 302 to `/admin/analytics/:code` (old page) |
| `/admin`, `/admin/*`, `/_serverFn/*` | TanStack Start (React SSR + server functions) |
| `/assets/*`, `/favicon.svg` | Static assets (Workers assets, never reach the Worker) |

Redirects never touch React.

## Project structure

```
src/
  server.ts               Worker entry: createApp + the TanStack Start handler
  router.tsx              Start router (per-request CSP nonce)
  routes/                 Admin UI (file routes)
    admin/login.tsx       Sign-in form
    admin/_authed.tsx     Layout; checks the session for every admin page
    admin/_authed/index.tsx            Links: search, pagination, create, edit, delete, reset
    admin/_authed/analytics.$code.tsx  Analytics for one link
  server/fns.ts           Server functions (each checks the session cookie)
  components/             LinkDialog, ClicksChart (SVG), Breakdown
  worker/                 Plain Worker code, no React
    app.ts                Routing, admin page gate, security headers
    redirect.ts           Short-link redirects
    analytics.ts          Click capture (UA, UTM, language) and reports
    links.ts              Link CRUD shared by the API and server functions
    api.ts                Bearer JSON API
    auth.ts               Key check, login/logout, CSRF checks
    session.ts            Signed session cookie
    rate-limit.ts         AUTH_RATE_LIMITER + D1 lockout
    security.ts           Validation, escaping, privacy helpers, CSP
    maintenance.ts        Daily cron
test/                     Vitest in the Workers runtime (Start replaced by a stub)
migrations/               D1 migrations
wrangler.toml             Production Worker "go" and preview Worker "go-next"
```

## Development

Requires pnpm and a sibling checkout of `@kardoe/ui` at
`../../components/kardoe-ui` (linked with `link:`; `.npmrc` sets a hoisted
`node_modules` so Vite's `preserveSymlinks` works with it).

```bash
pnpm install
cp .dev.vars.example .dev.vars        # then fill in ADMIN_KEY (32+ chars) and IP_HASH_SALT
pnpm db:migrate:local
pnpm dev                              # Vite + workerd; admin at /admin
pnpm check                            # tsc, eslint, vitest
pnpm build && pnpm preview            # production build served by workerd
```

In `pnpm dev` the CSP header is omitted (Vite injects inline scripts); it is
always sent in builds.

## Deploying

Always export the account (the login has two):
`export CLOUDFLARE_ACCOUNT_ID=19cf1906ef35218176ea7a01fb1032f7`.

```bash
pnpm deploy:preview      # build with CLOUDFLARE_ENV=preview, deploy "go-next" on workers.dev only
pnpm deploy:production   # build and deploy "go" with the custom domains
```

The Cloudflare Vite plugin writes the deployable config to
`dist/server/wrangler.json`; `wrangler deploy` follows
`.wrangler/deploy/config.json` to it. Check its `name` and `routes` before
deploying. Secrets per Worker: `ADMIN_KEY` (required, 32+ characters) and
`IP_HASH_SALT` (recommended):

```bash
npx wrangler secret put ADMIN_KEY --name go-next
```

## Usage

### Admin panel

Open `/admin` and sign in with the admin key. The server checks the key
(constant time, with the lockout below) and sets a session cookie:
`__Host-go_session`, `HttpOnly; Secure; SameSite=Strict`, valid for
`SESSION_TTL_HOURS` (12). The cookie is an HMAC-SHA256-signed expiry; the
signing key is derived from `ADMIN_KEY` with HKDF, so rotating `ADMIN_KEY`
signs everyone out. Sign out clears the cookie. Every admin page and every
server function verifies the cookie on the server. The key itself never
leaves the login request: it is not stored in the browser or put in a URL.

### API

For scripts. Every endpoint requires `Authorization: Bearer <ADMIN_KEY>`; the
key is not accepted in the query string and the session cookie is not
accepted here.

```bash
curl -H "Authorization: Bearer $ADMIN_KEY" https://go.kardoe.com/api/admin/links
```

- `GET /api/admin/links` - List links (`page`, `limit`, `search`)
- `POST /api/admin/links` - Create link (`shortCode`, `destinationUrl`, optional `notes`)
- `PUT /api/admin/links/:id` - Update link
- `DELETE /api/admin/links/:id` - Delete link and its analytics
- `POST /api/admin/links/:id/reset` - Reset click count and analytics
- `GET /api/admin/analytics` - Analytics rows (`linkId`, `country`, `dateFrom`, `dateTo`, `page`, `limit`)

Short codes must match `^[A-Za-z0-9_-]{1,64}$`. Reserved (any case): `admin`,
`api`, `analytics`, `health`, `assets`, `_serverFn`, `cdn-cgi`, `login`,
`logout`, `static`, `well-known`. Destinations must be public `https://` URLs
without embedded credentials.

### Redirects

`https://go.kardoe.com/github` answers `302` with `Cache-Control: private, no-store`, so edits to a link take effect immediately and every click is counted. The incoming query string is appended only when the destination has none of its own. Clicks are recorded after the response is sent (`ctx.waitUntil`); a tracking failure never affects the redirect.

### Analytics and privacy

Each click records country, region, city, ASN/organisation, Cloudflare colo, protocol, device type, user agent, referer, browser and OS (name and version, parsed server-side with ua-parser-js 1.x, MIT), the `utm_source`/`utm_medium`/`utm_campaign`/`utm_term`/`utm_content` of the short-link request, and the preferred language from `Accept-Language` (e.g. `en-GB`). To limit personal data:

- The full IP is never stored. With `IP_HASH_SALT` set, a salted SHA-256 hash is stored (used for "unique visitors"); without it, only the /24 (IPv4) or /48 (IPv6) network.
- Latitude, longitude and postal code are not stored.
- Referers are stored as origin + path; query strings and fragments are dropped.
- A daily cron (`[triggers]` in `wrangler.toml`) deletes analytics older than `ANALYTICS_RETENTION_DAYS` (default 90; `"0"` keeps them forever).
- Timestamps are stored in UTC. `DEFAULT_TIMEZONE` only affects how the admin UI labels times; the daily chart uses UTC days.

The analytics page shows total clicks, unique visitors, countries and the last 24 hours; clicks per day; breakdowns by country, city, device, browser, OS, referrer, UTM source and campaign, language and Cloudflare data centre; and the 50 most recent clicks. Ranges: 7, 30 or 90 days.

## Configuration

```toml
[vars]
DEFAULT_REDIRECT = "https://your-site.com"   # where / redirects
DEFAULT_TIMEZONE = "America/New_York"        # display only; storage is UTC
ANALYTICS_RETENTION_DAYS = "90"
SESSION_TTL_HOURS = "12"                     # admin session cookie lifetime
RATE_LIMIT_MAX_ATTEMPTS = "10"
RATE_LIMIT_WINDOW_MINUTES = "15"
RATE_LIMIT_BLOCK_DURATION_MINUTES = "60"
```

Secrets: `ADMIN_KEY` (required) and `IP_HASH_SALT` (recommended), set with `wrangler secret put` or `.dev.vars` locally.

### Rate limiting

Login (`/api/session`) and the Bearer API are protected in two layers:

1. **Workers Rate Limiting binding** (`AUTH_RATE_LIMITER` in `wrangler.toml`): caps login and API requests per client IP (30 per 60 s here). Remove the `[[ratelimits]]` block to disable it.
2. **D1 lockout**: after `RATE_LIMIT_MAX_ATTEMPTS` wrong keys within `RATE_LIMIT_WINDOW_MINUTES`, the IP is blocked for `RATE_LIMIT_BLOCK_DURATION_MINUTES`. The counter is updated with a single atomic UPSERT, so concurrent guesses cannot race past it.

Both fail closed: if the limiter or D1 errors, the request is refused. Requests without `CF-Connecting-IP` are refused rather than sharing one bucket. The daily cron prunes expired `rate_limit` rows.

## Database

Apply migrations with `pnpm db:migrate:local` or `pnpm db:migrate:remote`:

- `000_initial_schema.sql` - links and analytics tables
- `001_rate_limiting.sql` - rate_limit table
- `002_purge_admin_key_referers.sql` - one-off: deletes analytics rows whose referer contains `key=` (left by the old `?key=` admin URLs)
- `003_analytics_privacy.sql` - drops latitude/longitude/postal_code, clears stored IPs, strips referer query strings
- `004_analytics_client_details.sql` - adds browser, OS, UTM and language columns (ADD COLUMN only)

## Security

- Admin key is a Wrangler secret (32+ characters), compared in constant time (SHA-256 + `timingSafeEqual`)
- Session cookie: signed, `HttpOnly; Secure; SameSite=Strict`, `__Host-` prefix; login and logout also require a same-origin `Origin` and JSON body; Start's own CSRF middleware guards server functions
- Admin pages send a strict CSP with a per-request nonce: `default-src 'none'; script-src 'self' 'nonce-…'; style-src 'self' 'nonce-…'; base-uri 'none'; frame-ancestors 'none'` (no `unsafe-inline`), plus `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`
- React escapes all rendered values; referers are linked only when they are http(s); ESLint forbids `innerHTML` and `dangerouslySetInnerHTML`
- No CORS headers: the admin UI is same-origin
- Generic error messages; details go to the Worker logs only
- Prepared statements for all SQL

If an admin key was ever committed or used in a URL, rotate it: `npx wrangler secret put ADMIN_KEY`.

## Further documentation

- [SECURITY_AUDIT.md](SECURITY_AUDIT.md) - audit findings and their status
- [RATE_LIMITING.md](RATE_LIMITING.md) - rate limiting design and operations
- [ERROR_CODES.md](ERROR_CODES.md) - API error codes

## Technologies

- **Backend**: Cloudflare Workers, D1 (SQLite), Workers Rate Limiting, Cron Triggers
- **Frontend**: TanStack Start (React 19, SSR) on Vite with `@cloudflare/vite-plugin`, `@kardoe/ui` (Base UI + Tailwind v4)
- **Tests**: Vitest with `@cloudflare/vitest-plugin`
