# API Error Codes Reference

All admin API errors are JSON:

```json
{ "error": "Human-readable message", "errorCode": "MACHINE_READABLE_CODE" }
```

Some errors add fields (`missing`, `retryAfter`, `hint`). Server errors never
include internal details; check `npx wrangler tail` for those.

Every admin request needs `Authorization: Bearer <ADMIN_KEY>`. The key is not
accepted in the query string.

```bash
curl -H "Authorization: Bearer $ADMIN_KEY" https://your-domain/api/admin/links
```

## Configuration (503)

| Code | Meaning | Fix |
|------|---------|-----|
| `ADMIN_KEY_NOT_CONFIGURED` | The `ADMIN_KEY` secret is missing or shorter than 32 characters | `npx wrangler secret put ADMIN_KEY` (or set it in `.dev.vars` locally) |

## Request (400)

| Code | Meaning |
|------|---------|
| `CLIENT_IP_UNAVAILABLE` | No `CF-Connecting-IP` header, so the request cannot be rate limited |
| `INVALID_JSON` | Body is not a JSON object |
| `MISSING_FIELDS` | `shortCode` or `destinationUrl` missing; see `missing` |
| `INVALID_SHORTCODE` | Short code does not match `^[A-Za-z0-9_-]{1,64}$` |
| `RESERVED_SHORTCODE` | `admin`, `api`, `analytics` or `health` |
| `INVALID_NOTES` | Notes not a string or longer than 500 characters |
| `MALFORMED_URL` | Destination is not a valid URL |
| `URL_TOO_LONG` | Destination longer than 2048 characters |
| `INSECURE_PROTOCOL` | Destination is not `https:` |
| `MISSING_HOSTNAME` | Destination has no hostname |
| `CREDENTIALS_IN_URL` | Destination contains `user:password@` |
| `PRIVATE_NETWORK_BLOCKED` | Destination is `localhost`, `*.local`, `*.internal` or a private/loopback/link-local IP literal |

## Authentication (401)

| Code | Meaning |
|------|---------|
| `MISSING_ADMIN_KEY` | No `Authorization: Bearer` header (a `?key=` parameter does not count). Not counted as a failed attempt. |
| `INVALID_ADMIN_KEY` | Wrong key. Counted towards the lockout. |

## Not found (404) / method (405)

| Code | Meaning |
|------|---------|
| `LINK_NOT_FOUND` | No link with that ID |
| `ENDPOINT_NOT_FOUND` | Unknown API path |
| `METHOD_NOT_ALLOWED` | Known path, unsupported HTTP method |

## Conflict (409)

| Code | Meaning |
|------|---------|
| `SHORTCODE_ALREADY_EXISTS` | Another link already uses that short code |

## Rate limiting (429)

| Code | Meaning |
|------|---------|
| `RATE_LIMIT_EXCEEDED` | Too many requests or too many failed keys from this IP. `retryAfter` (seconds) and the `Retry-After` header say when to retry. See [RATE_LIMITING.md](RATE_LIMITING.md). |

## Server (500)

| Code | Meaning |
|------|---------|
| `DB_QUERY_FAILED` | Reading links or analytics failed |
| `DB_INSERT_FAILED` | Creating a link failed |
| `DB_UPDATE_FAILED` | Updating a link failed |
| `DB_DELETE_FAILED` | Deleting a link failed |
| `DB_RESET_FAILED` | Resetting statistics failed |

The usual causes are missing migrations (`npm run db:migrate:remote`) or a
wrong `database_id` in `wrangler.toml`.

## Non-API responses

- Redirect failures return `text/plain` 500 with `Error Code: REDIRECT_FAILED`.
- Unknown short codes return `text/plain` 404 "Short link not found."
- `/analytics/:shortCode` returns `text/plain` errors with the same status
  codes as the API (401, 429, 503, 404).
