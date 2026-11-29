# Rate Limiting

Login (`POST /api/session`) and the Bearer API (`/api/admin/*`) are protected by two
layers. Redirects and the admin pages (which need a valid session cookie) are not rate limited.

## Layer 1: Workers Rate Limiting binding

```toml
[[ratelimits]]
name = "AUTH_RATE_LIMITER"
namespace_id = "1001"
simple = { limit = 30, period = 60 }
```

Every admin request calls `env.AUTH_RATE_LIMITER.limit({ key: ip })`. Over the
limit the Worker returns `429 RATE_LIMIT_EXCEEDED` with `Retry-After: 60`.
`period` must be 10 or 60 seconds. The binding counts per Cloudflare location
and is approximate, which is fine for a burst limiter. Remove the block to turn
it off; layer 2 keeps working.

## Layer 2: D1 failed-attempt lockout

```toml
RATE_LIMIT_MAX_ATTEMPTS = "10"           # failures allowed per window
RATE_LIMIT_WINDOW_MINUTES = "15"         # window length
RATE_LIMIT_BLOCK_DURATION_MINUTES = "60" # block length once exceeded
```

- A wrong key records a failure in the `rate_limit` table (migration
  `001_rate_limiting.sql`) with a single atomic statement:
  `INSERT ... ON CONFLICT(ip_address) DO UPDATE ... RETURNING`. It increments
  the counter (or resets it when the window has expired) and sets
  `blocked_until` in the same statement, so concurrent requests cannot race
  past the limit.
- Before checking the key, the Worker reads `blocked_until`; if it is in the
  future the request gets `429` with `Retry-After` set to the remaining seconds.
- A missing `Authorization` header is not counted as a failure.
- A correct key deletes the IP's row.

## Failure behaviour

- **Fails closed.** If the binding or D1 throws, the request is refused with
  `429` instead of being let through.
- **No shared bucket.** Requests without `CF-Connecting-IP` get
  `400 CLIENT_IP_UNAVAILABLE`. Cloudflare always sets this header, and
  `wrangler dev` sets it locally, so this only affects unusual clients.

## Pruning

The daily cron (`[triggers] crons = ["17 3 * * *"]`) deletes rows whose last
attempt is older than the window and whose block has expired.

## Operations

```bash
# Blocked IPs
npx wrangler d1 execute go --remote --command \
  "SELECT ip_address, failed_attempts, blocked_until FROM rate_limit WHERE blocked_until > strftime('%Y-%m-%dT%H:%M:%fZ','now')"

# Unblock one IP
npx wrangler d1 execute go --remote --command "DELETE FROM rate_limit WHERE ip_address = '203.0.113.5'"

# Logs
npx wrangler tail
```

Failures are logged as `[AUTH] Failed attempt N/MAX`, without the IP.

## Testing

`npm test` includes a lockout test. Against `npm run dev:worker`:

```bash
ADMIN_KEY='your .dev.vars key' ./test-rate-limit.sh
```
