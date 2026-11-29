import { createExecutionContext, createScheduledController, env as testEnv, waitOnExecutionContext } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDeviceType, getLinkAnalytics, parseLanguage, parseUserAgent, parseUtm } from '../src/worker/analytics';
import { safeNext } from '../src/worker/app';
import {
  anonymizeIp,
  constantTimeEqual,
  escapeHtml,
  formatInTimezone,
  RESERVED_SHORT_CODES,
  safeHref,
  sanitizeReferer,
  utcTimestamp,
  validateDestinationUrl,
  validateShortCode,
} from '../src/worker/security';
import { createSessionToken, SESSION_COOKIE, verifySessionToken } from '../src/worker/session';
import worker, { startCalls } from './test-entry';

const env = testEnv as unknown as Env;
const KEY = env.ADMIN_KEY;
const BASE = 'https://go.test';
let ipCounter = 0;

function nextIp() {
  ipCounter += 1;
  return `203.0.113.${ipCounter % 250}`;
}

interface CallOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  ip?: string | null;
  key?: string;
  cookie?: string;
  workerEnv?: Env;
}

async function call(path: string, { method = 'GET', headers = {}, body, ip = nextIp(), key, cookie, workerEnv = env }: CallOptions = {}) {
  const h = new Headers(headers);
  if (ip) h.set('CF-Connecting-IP', ip);
  if (key) h.set('Authorization', `Bearer ${key}`);
  if (cookie) h.set('Cookie', cookie);
  if (body !== undefined) h.set('Content-Type', 'application/json');
  const request = new Request(BASE + path, {
    method,
    headers: h,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
  const ctx = createExecutionContext();
  const response = await worker.fetch(request, workerEnv, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

/** POST /api/session the way the login form does. */
function login(key: string, ip = nextIp(), extraHeaders: Record<string, string> = {}) {
  return call('/api/session', { method: 'POST', body: { key }, ip, headers: { Origin: BASE, ...extraHeaders } });
}

function cookieFrom(res: Response): string {
  const header = res.headers.get('Set-Cookie') || '';
  return header.split(';')[0];
}

async function sessionCookie(): Promise<string> {
  const { token } = await createSessionToken(env);
  return `${SESSION_COOKIE}=${token}`;
}

async function insertLink(shortCode: string, destination: string, notes: string | null = null): Promise<number> {
  const r = await env.GO_LINKS.prepare('INSERT INTO links (short_code, destination_url, notes) VALUES (?1, ?2, ?3)')
    .bind(shortCode, destination, notes)
    .run();
  return Number(r.meta.last_row_id);
}

beforeEach(async () => {
  await env.GO_LINKS.exec('DELETE FROM analytics; DELETE FROM links; DELETE FROM rate_limit;');
  startCalls.length = 0;
});

describe('escapeHtml', () => {
  it('escapes all HTML metacharacters', () => {
    expect(escapeHtml(`<script>"x"&'y'\`</script>`)).toBe('&lt;script&gt;&quot;x&quot;&amp;&#39;y&#39;&#96;&lt;/script&gt;');
    expect(escapeHtml(null)).toBe('');
    expect(escapeHtml(42)).toBe('42');
  });
});

describe('Bearer API authentication', () => {
  it('accepts the admin key in an Authorization: Bearer header', async () => {
    const res = await call('/api/admin/links', { key: KEY });
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('rejects a wrong Bearer key', async () => {
    const res = await call('/api/admin/links', { key: 'x'.repeat(40) });
    expect(res.status).toBe(401);
    expect(((await res.json()) as { errorCode: string }).errorCode).toBe('INVALID_ADMIN_KEY');
  });

  it('does not accept the key in the query string', async () => {
    const res = await call(`/api/admin/links?key=${encodeURIComponent(KEY)}`);
    expect(res.status).toBe(401);
    expect(((await res.json()) as { errorCode: string }).errorCode).toBe('MISSING_ADMIN_KEY');

    // The admin UI ignores it too: still sent to the login page.
    const page = await call(`/admin?key=${encodeURIComponent(KEY)}`);
    expect(page.status).toBe(302);
    expect(page.headers.get('Location')).toMatch(/^\/admin\/login/);
    expect(page.headers.get('Set-Cookie')).toBeNull();
  });

  it('does not accept a session cookie in place of the Bearer key', async () => {
    const res = await call('/api/admin/links', { cookie: await sessionCookie() });
    expect(res.status).toBe(401);
  });

  it('refuses admin access when ADMIN_KEY is missing or too short', async () => {
    const weak = { ...env, ADMIN_KEY: 'short' } as Env;
    const res = await call('/api/admin/links', { key: 'short', workerEnv: weak });
    expect(res.status).toBe(503);
    const loginRes = await call('/api/session', { method: 'POST', body: { key: 'short' }, headers: { Origin: BASE }, workerEnv: weak });
    expect(loginRes.status).toBe(503);
    expect(loginRes.headers.get('Set-Cookie')).toBeNull();
  });

  it('refuses requests without a client IP instead of sharing a bucket', async () => {
    expect((await call('/api/admin/links', { key: KEY, ip: null })).status).toBe(400);
    expect((await login(KEY, '')).status).toBe(400);
  });

  it('locks an IP out after too many failed attempts', async () => {
    const ip = '198.51.100.7';
    const max = Number(env.RATE_LIMIT_MAX_ATTEMPTS);
    for (let i = 0; i < max; i++) {
      expect((await call('/api/admin/links', { key: 'w'.repeat(40), ip })).status).toBe(401);
    }
    const blocked = await call('/api/admin/links', { key: KEY, ip });
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('Retry-After')).toBeTruthy();
  });

  it('compares keys in constant time via SHA-256 + timingSafeEqual', async () => {
    expect(await constantTimeEqual('abc', 'abc')).toBe(true);
    expect(await constantTimeEqual('abc', 'abd')).toBe(false);
    expect(await constantTimeEqual('abc', 'abcd')).toBe(false);
  });
});

describe('session login', () => {
  it('sets an HttpOnly, Secure, SameSite=Strict host-only cookie on the right key', async () => {
    const res = await login(KEY);
    expect(res.status).toBe(200);
    const setCookie = res.headers.get('Set-Cookie') || '';
    expect(setCookie).toMatch(new RegExp(`^${SESSION_COOKIE}=[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+;`));
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=Strict');
    expect(setCookie).toContain('Path=/');
    expect(setCookie).not.toMatch(/Domain=/i);
    expect(setCookie).toContain(`Max-Age=${12 * 3600}`);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    // The cookie is not the key.
    expect(setCookie).not.toContain(KEY);

    const page = await call('/admin', { cookie: cookieFrom(res) });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('admin /admin');
  });

  it('rejects a wrong key without setting a cookie', async () => {
    const res = await login('x'.repeat(40));
    expect(res.status).toBe(401);
    expect(res.headers.get('Set-Cookie')).toBeNull();
    expect(((await res.json()) as { errorCode: string }).errorCode).toBe('INVALID_ADMIN_KEY');
  });

  it('locks an IP out of login after too many failed attempts, even with the right key', async () => {
    const ip = '198.51.100.9';
    const max = Number(env.RATE_LIMIT_MAX_ATTEMPTS);
    for (let i = 0; i < max; i++) expect((await login('z'.repeat(40), ip)).status).toBe(401);
    const blocked = await login(KEY, ip);
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('Retry-After')).toBeTruthy();
    expect(blocked.headers.get('Set-Cookie')).toBeNull();
    // Login failures and API failures share the same lockout.
    expect((await call('/api/admin/links', { key: KEY, ip })).status).toBe(429);
  });

  it('clears the failed-attempt counter after a successful login', async () => {
    const ip = '198.51.100.10';
    await login('y'.repeat(40), ip);
    expect(await env.GO_LINKS.prepare('SELECT COUNT(*) AS n FROM rate_limit').first('n')).toBe(1);
    expect((await login(KEY, ip)).status).toBe(200);
    expect(await env.GO_LINKS.prepare('SELECT COUNT(*) AS n FROM rate_limit').first('n')).toBe(0);
  });

  it('refuses cross-site and non-JSON login requests', async () => {
    expect((await login(KEY, nextIp(), { Origin: 'https://evil.example' })).status).toBe(403);
    const form = await call('/api/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: BASE },
      ip: nextIp(),
    });
    expect(form.status).toBe(403);
    expect((await call('/api/session')).status).toBe(405);
  });

  it('logout clears the cookie', async () => {
    const res = await call('/api/session/logout', { method: 'POST', headers: { Origin: BASE } });
    expect(res.status).toBe(200);
    const setCookie = res.headers.get('Set-Cookie') || '';
    expect(setCookie).toMatch(new RegExp(`^${SESSION_COOKIE}=;`));
    expect(setCookie).toContain('Max-Age=0');
    expect((await call('/api/session/logout', { method: 'POST', headers: { Origin: 'https://evil.example' } })).status).toBe(403);
  });

  it('rejects expired, tampered, foreign and garbage cookies', async () => {
    const now = Date.now();
    const { token } = await createSessionToken(env, now);
    expect(await verifySessionToken(env, token, now)).not.toBeNull();

    // Expired: 12h TTL.
    expect(await verifySessionToken(env, token, now + 12 * 3600_000 + 1000)).toBeNull();

    // Tampered payload (extend expiry) with the original signature.
    const [body, sig] = token.split('.');
    const payload = JSON.parse(atob(body.replace(/-/g, '+').replace(/_/g, '/')));
    const forged = btoa(JSON.stringify({ ...payload, exp: payload.exp + 86_400 }))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    expect(await verifySessionToken(env, `${forged}.${sig}`, now)).toBeNull();

    // Tampered signature.
    const flipped = sig.slice(0, -1) + (sig.endsWith('A') ? 'B' : 'A');
    expect(await verifySessionToken(env, `${body}.${flipped}`, now)).toBeNull();

    // Signed with a different ADMIN_KEY (e.g. after rotation).
    const other = await createSessionToken({ ...env, ADMIN_KEY: 'another-admin-key-0123456789abcdefghijk' } as Env, now);
    expect(await verifySessionToken(env, other.token, now)).toBeNull();

    for (const junk of ['', 'abc', 'a.b.c', `${body}.`, '.'.repeat(600)]) {
      expect(await verifySessionToken(env, junk, now)).toBeNull();
    }

    // And over HTTP: a forged cookie gets the login redirect.
    const res = await call('/admin', { cookie: `${SESSION_COOKIE}=${forged}.${sig}` });
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/admin/login');
  });

  it('only redirects back into the admin UI after login', () => {
    expect(safeNext('/admin/analytics/x?days=7')).toBe('/admin/analytics/x?days=7');
    for (const bad of [null, '', 'https://evil.example', '//evil.example', '/\\evil', '/gh', '/admin/login']) {
      expect(safeNext(bad)).toBe('/admin');
    }
  });
});

describe('admin pages', () => {
  it('redirect to the login page without a session and keep the target', async () => {
    const res = await call('/admin/analytics/gh?days=7');
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe(`/admin/login?next=${encodeURIComponent('/admin/analytics/gh?days=7')}`);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(startCalls).toHaveLength(0);
  });

  it('serve the login page without a session, and skip it with one', async () => {
    expect((await call('/admin/login')).status).toBe(200);
    const res = await call('/admin/login?next=%2Fadmin%2Fanalytics%2Fgh', { cookie: await sessionCookie() });
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/admin/analytics/gh');
  });

  it('render with a strict per-request CSP nonce and security headers', async () => {
    const cookie = await sessionCookie();
    const a = await call('/admin', { cookie });
    const b = await call('/admin', { cookie });
    expect(a.status).toBe(200);
    const csp = a.headers.get('Content-Security-Policy') || '';
    const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
    expect(nonce).toBeTruthy();
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain(`script-src 'self' 'nonce-${nonce}'`);
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("base-uri 'none'");
    // The nonce handed to Start is the one in the header, and it changes per request.
    expect(await a.text()).toContain(`content="${nonce}"`);
    expect(b.headers.get('Content-Security-Policy')).not.toBe(csp);
    expect(a.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(a.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(a.headers.get('X-Frame-Options')).toBe('DENY');
    expect(a.headers.get('Cache-Control')).toBe('no-store');
  });

  it('pass server-function calls to Start with no-store headers', async () => {
    const res = await call('/_serverFn/abc', { method: 'POST', cookie: await sessionCookie() });
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(startCalls).toHaveLength(1);
  });

  it('move the old /analytics/:code page into the admin UI', async () => {
    const res = await call('/analytics/gh');
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/admin/analytics/gh');
    expect((await call('/analytics/a/b')).status).toBe(404);
  });
});

describe('redirects', () => {
  it('uses 302 with Cache-Control: private, no-store', async () => {
    await insertLink('gh', 'https://github.com/');
    const res = await call('/gh?x=1');
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('https://github.com/?x=1');
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');

    const root = await call('/');
    expect(root.status).toBe(302);
    expect(root.headers.get('Location')).toBe(env.DEFAULT_REDIRECT);
    expect(root.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('keeps the destination query and only appends the incoming one when there is none', async () => {
    await insertLink('q', 'https://example.com/page?ref=go');
    await insertLink('p', 'https://example.com/page');
    expect((await call('/q?utm_source=x')).headers.get('Location')).toBe('https://example.com/page?ref=go');
    expect((await call('/p?utm_source=x&b=2')).headers.get('Location')).toBe('https://example.com/page?utm_source=x&b=2');
    expect((await call('/p')).headers.get('Location')).toBe('https://example.com/page');
  });

  it('looks codes up case-sensitively', async () => {
    await insertLink('LinkedIn', 'https://www.linkedin.com/');
    expect((await call('/LinkedIn')).status).toBe(302);
    expect((await call('/linkedin')).status).toBe(404);
  });

  it('never renders redirects through Start', async () => {
    await insertLink('gh', 'https://github.com/');
    await call('/gh');
    await call('/nope');
    await call('/');
    await call('/health');
    expect(startCalls).toHaveLength(0);
  });

  it('records the click after responding (waitUntil)', async () => {
    await insertLink('w', 'https://example.com/');
    await call('/w');
    const link = await env.GO_LINKS.prepare('SELECT click_count FROM links WHERE short_code = ?1').bind('w').first<{ click_count: number }>();
    expect(link?.click_count).toBe(1);
  });

  it('still redirects when click tracking fails', async () => {
    await insertLink('safe', 'https://example.com/');
    // A D1 binding whose writes fail: lookups work, tracking throws.
    const brokenDb = new Proxy(env.GO_LINKS, {
      get(target, prop) {
        if (prop === 'prepare') {
          return (sql: string) => {
            if (/^\s*(INSERT|UPDATE)/i.test(sql)) throw new Error('write failed');
            return target.prepare(sql);
          };
        }
        const value = Reflect.get(target, prop);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const res = await call('/safe', { workerEnv: { ...env, GO_LINKS: brokenDb } as Env });
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('https://example.com/');
  });

  it('returns 404 text for unknown codes and nested paths', async () => {
    const res = await call('/nope');
    expect(res.status).toBe(404);
    expect(res.headers.get('Content-Type')).toContain('text/plain');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.text()).toContain('Short link not found');
    expect((await call('/a/b')).status).toBe(404);
  });

  it('serves /health', async () => {
    const res = await call('/health');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('OK');
  });
});

describe('shortCode validation', () => {
  it('accepts valid codes and rejects invalid or reserved ones', () => {
    expect(validateShortCode('abc-DEF_123').valid).toBe(true);
    expect(validateShortCode('a'.repeat(64)).valid).toBe(true);
    for (const bad of ['', 'a'.repeat(65), 'has space', 'a/b', '<x>', 'dot.com', '"q"']) {
      expect(validateShortCode(bad).valid).toBe(false);
    }
    for (const reserved of ['admin', 'api', 'analytics', 'health', 'Admin']) {
      const r = validateShortCode(reserved);
      expect(r.valid === false && r.errorCode).toBe('RESERVED_SHORTCODE');
    }
  });

  it('reserves every route prefix and asset path of the new app', () => {
    for (const code of ['assets', '_serverFn', '_SERVERFN', 'cdn-cgi', 'login', 'logout', 'ASSETS']) {
      const r = validateShortCode(code);
      expect(r.valid === false && r.errorCode).toBe('RESERVED_SHORTCODE');
    }
    // Each reserved prefix is either served by the Worker itself or not a valid code.
    expect([...RESERVED_SHORT_CODES].every((c) => c === c.toLowerCase())).toBe(true);
  });

  it('is enforced by the create endpoint', async () => {
    const bad = await call('/api/admin/links', {
      method: 'POST', key: KEY, body: { shortCode: '<img src=x>', destinationUrl: 'https://example.com' },
    });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { errorCode: string }).errorCode).toBe('INVALID_SHORTCODE');

    for (const shortCode of ['admin', '_serverFn', 'assets']) {
      const reserved = await call('/api/admin/links', {
        method: 'POST', key: KEY, body: { shortCode, destinationUrl: 'https://example.com' },
      });
      expect(reserved.status).toBe(400);
      expect(((await reserved.json()) as { errorCode: string }).errorCode).toBe('RESERVED_SHORTCODE');
    }
  });

  it('stores the normalised URL, not the raw input', async () => {
    const res = await call('/api/admin/links', {
      method: 'POST', key: KEY, body: { shortCode: 'norm', destinationUrl: 'HTTPS://Example.COM/a b' },
    });
    expect(res.status).toBe(200);
    const row = await env.GO_LINKS.prepare('SELECT destination_url FROM links WHERE short_code = ?1').bind('norm').first<{ destination_url: string }>();
    expect(row?.destination_url).toBe('https://example.com/a%20b');
  });

  it('rejects non-https, private and credential URLs', () => {
    for (const bad of ['javascript:alert(1)', 'http://example.com', 'https://localhost/', 'https://10.0.0.1/',
      'https://172.20.0.1/', 'https://[::1]/', 'https://user:pass@example.com/', 'not a url']) {
      expect(validateDestinationUrl(bad).valid).toBe(false);
    }
    expect(validateDestinationUrl('https://example.com/x').valid).toBe(true);
  });
});

describe('JSON API CRUD', () => {
  it('creates, lists, searches, updates, resets and deletes links', async () => {
    const created = await call('/api/admin/links', {
      method: 'POST', key: KEY, body: { shortCode: 'crud', destinationUrl: 'https://example.com/a', notes: 'first' },
    });
    expect(created.status).toBe(200);
    const { id } = (await created.json()) as { id: number };

    const dup = await call('/api/admin/links', { method: 'POST', key: KEY, body: { shortCode: 'crud', destinationUrl: 'https://example.com/b' } });
    expect(dup.status).toBe(409);

    const list = (await (await call('/api/admin/links?search=crud', { key: KEY })).json()) as { links: { short_code: string }[]; pagination: { total: number } };
    expect(list.pagination.total).toBe(1);
    // LIKE wildcards in the search are literal.
    const wild = (await (await call('/api/admin/links?search=%25', { key: KEY })).json()) as { pagination: { total: number } };
    expect(wild.pagination.total).toBe(0);

    const updated = await call(`/api/admin/links/${id}`, { method: 'PUT', key: KEY, body: { shortCode: 'crud2', destinationUrl: 'https://example.com/c' } });
    expect(updated.status).toBe(200);
    await call('/crud2');
    const reset = (await (await call(`/api/admin/links/${id}/reset`, { method: 'POST', key: KEY })).json()) as { analyticsRecordsDeleted: number };
    expect(reset.analyticsRecordsDeleted).toBe(1);

    expect((await call(`/api/admin/links/${id}`, { method: 'DELETE', key: KEY })).status).toBe(200);
    expect((await call(`/api/admin/links/${id}`, { method: 'DELETE', key: KEY })).status).toBe(404);
    expect((await call('/crud2')).status).toBe(404);
  });
});

describe('analytics capture', () => {
  it('stores only a sanitised referer and never the full IP or precise location', async () => {
    await insertLink('priv', 'https://example.com/');
    await call('/priv', {
      ip: '198.51.100.23',
      headers: { Referer: 'https://ref.example/page?key=secret#frag', 'User-Agent': 'Mozilla/5.0' },
    });
    const row = (await env.GO_LINKS.prepare('SELECT * FROM analytics').first()) as Record<string, unknown>;
    expect(row.referer).toBe('https://ref.example/page');
    expect(row.ip_address).not.toContain('198.51.100.23');
    expect(row.ip_address).toBe(await anonymizeIp('198.51.100.23', env.IP_HASH_SALT));
    expect('latitude' in row).toBe(false);
    expect('longitude' in row).toBe(false);
    expect('postal_code' in row).toBe(false);
  });

  it('records browser, OS, UTM parameters and language', async () => {
    await insertLink('rich', 'https://example.com/landing');
    const res = await call('/rich?utm_source=newsletter&utm_medium=email&utm_campaign=launch&utm_term=go&utm_content=hero', {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Accept-Language': 'en-GB,en;q=0.9,fr;q=0.8',
      },
    });
    // The incoming query (including UTM) is passed through to the destination.
    expect(res.headers.get('Location')).toBe(
      'https://example.com/landing?utm_source=newsletter&utm_medium=email&utm_campaign=launch&utm_term=go&utm_content=hero',
    );
    const row = (await env.GO_LINKS.prepare('SELECT * FROM analytics').first()) as Record<string, unknown>;
    expect(row).toMatchObject({
      browser_name: 'Chrome',
      browser_version: '131.0.0.0',
      os_name: 'Mac OS',
      os_version: '10.15.7',
      device_type: 'desktop',
      utm_source: 'newsletter',
      utm_medium: 'email',
      utm_campaign: 'launch',
      utm_term: 'go',
      utm_content: 'hero',
      language: 'en-GB',
    });
    expect(String(row.timestamp)).toMatch(/Z$/);
  });

  it('parses user agents, UTM and Accept-Language defensively', () => {
    expect(parseUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'))
      .toMatchObject({ browserName: 'Mobile Safari', osName: 'iOS', osVersion: '18.1' });
    expect(parseUserAgent('')).toEqual({ browserName: '', browserVersion: '', osName: '', osVersion: '' });
    expect(getDeviceType('Googlebot/2.1')).toBe('bot');

    const utm = parseUtm(new URL(`https://go.test/x?utm_source=${'a'.repeat(500)}&utm_medium=%00e%0Amail`));
    expect(utm.utm_source).toHaveLength(200);
    expect(utm.utm_medium).toBe('email');
    expect(utm.utm_campaign).toBe('');

    expect(parseLanguage('fr-ca;q=0.5, de;q=0.9')).toBe('de');
    expect(parseLanguage('en-us')).toBe('en-US');
    expect(parseLanguage('*')).toBe('');
    expect(parseLanguage('<script>, en')).toBe('en');
    expect(parseLanguage(null)).toBe('');
  });

  it('summarises clicks for the analytics page', async () => {
    const id = await insertLink('sum', 'https://example.com/');
    const insert = env.GO_LINKS.prepare(
      'INSERT INTO analytics (link_id, ip_address, country, city, browser_name, os_name, device_type, referer, utm_source, language, colo, timestamp) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)',
    );
    const now = Date.now();
    const iso = (ms: number) => new Date(ms).toISOString();
    await env.GO_LINKS.batch([
      insert.bind(id, 'h:a', 'GB', 'London', 'Chrome', 'Mac OS', 'desktop', 'https://news.example/a', 'newsletter', 'en-GB', 'LHR', iso(now - 1000)),
      insert.bind(id, 'h:a', 'GB', 'London', 'Chrome', 'Mac OS', 'desktop', 'https://news.example/b', 'newsletter', 'en-GB', 'LHR', iso(now - 2000)),
      insert.bind(id, 'h:b', 'US', 'Boston', 'Safari', 'iOS', 'mobile', '', '', 'en-US', 'BOS', iso(now - 3 * 86_400_000)),
      insert.bind(id, 'h:c', 'US', 'Boston', 'Safari', 'iOS', 'mobile', '', '', 'en-US', 'BOS', iso(now - 200 * 86_400_000)),
    ]);
    await env.GO_LINKS.prepare('UPDATE links SET click_count = 4 WHERE id = ?1').bind(id).run();

    const result = await getLinkAnalytics(env, 'sum', 30, now);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const a = result.data;
    expect(a.totals).toEqual({ clicks: 4, trackedClicks: 3, uniqueVisitors: 2, countries: 2, last24h: 2 });
    expect(a.series).toHaveLength(30);
    expect(a.series.reduce((s, d) => s + d.count, 0)).toBe(3);
    expect(a.breakdowns.country).toEqual([{ label: 'GB', count: 2 }, { label: 'US', count: 1 }]);
    expect(a.breakdowns.city[0]).toEqual({ label: 'London, GB', count: 2 });
    expect(a.breakdowns.referrer).toEqual([{ label: 'news.example', count: 2 }, { label: 'Direct / none', count: 1 }]);
    expect(a.breakdowns.utmSource).toEqual([{ label: 'newsletter', count: 2 }, { label: '(none)', count: 1 }]);
    expect(a.breakdowns.browser[0].label).toBe('Chrome');
    expect(a.breakdowns.os.map((b) => b.label)).toEqual(['Mac OS', 'iOS']);
    expect(a.breakdowns.language[0]).toEqual({ label: 'en-GB', count: 2 });
    expect(a.breakdowns.colo.map((b) => b.label)).toEqual(['LHR', 'BOS']);
    expect(a.recent).toHaveLength(4);

    expect((await getLinkAnalytics(env, 'missing', 30)).ok).toBe(false);
  });

  it('only links http(s) referers and does not crash on malformed ones', () => {
    expect(safeHref('javascript:alert(document.cookie)//')).toBeNull();
    expect(safeHref('not a url at all <script>')).toBeNull();
    expect(safeHref('https://ref.example/path?q=<script>')).toBe('https://ref.example/path?q=%3Cscript%3E');
    expect(sanitizeReferer('::::not a url')).toBe('');
    expect(sanitizeReferer('javascript:alert(1)')).toBe('');
  });
});

describe('timestamps', () => {
  it('stores real UTC even when DEFAULT_TIMEZONE is America/New_York', async () => {
    expect(env.DEFAULT_TIMEZONE).toBe('America/New_York');
    await insertLink('tz', 'https://example.com/');
    const before = Date.now();
    await call('/tz');
    const row = await env.GO_LINKS.prepare('SELECT timestamp FROM analytics').first<{ timestamp: string }>();
    expect(row?.timestamp).toMatch(/Z$/);
    expect(Math.abs(Date.parse(row!.timestamp) - before)).toBeLessThan(60_000);
  });

  it('utcTimestamp returns ISO UTC and formatInTimezone shows the zone', () => {
    const d = new Date('2026-01-15T17:00:00.000Z');
    expect(utcTimestamp(d)).toBe('2026-01-15T17:00:00.000Z');
    expect(formatInTimezone('2026-01-15T17:00:00.000Z', 'America/New_York')).toMatch(/12:00\s?PM EST/);
    // SQLite CURRENT_TIMESTAMP values are UTC without a zone marker.
    expect(formatInTimezone('2026-01-15 17:00:00', 'America/New_York')).toMatch(/12:00\s?PM EST/);
  });
});

describe('maintenance cron', () => {
  it('deletes analytics older than ANALYTICS_RETENTION_DAYS and prunes rate_limit', async () => {
    const id = await insertLink('old', 'https://example.com/');
    const old = new Date(Date.now() - 400 * 86_400_000).toISOString();
    await env.GO_LINKS.prepare('INSERT INTO analytics (link_id, timestamp) VALUES (?1, ?2), (?1, ?3)')
      .bind(id, old, utcTimestamp())
      .run();
    await env.GO_LINKS.prepare(
      'INSERT INTO rate_limit (ip_address, failed_attempts, first_attempt_at, last_attempt_at) VALUES (?1, 1, ?2, ?2)',
    ).bind('192.0.2.1', old).run();

    const ctx = createExecutionContext();
    await worker.scheduled(createScheduledController(), env, ctx);
    await waitOnExecutionContext(ctx);

    expect(await env.GO_LINKS.prepare('SELECT COUNT(*) AS n FROM analytics').first('n')).toBe(1);
    expect(await env.GO_LINKS.prepare('SELECT COUNT(*) AS n FROM rate_limit').first('n')).toBe(0);
  });
});

describe('errors', () => {
  it('404 for unknown API endpoints does not list endpoints', async () => {
    const res = await call('/api/admin/secret', { key: KEY });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Not found', errorCode: 'ENDPOINT_NOT_FOUND' });
    expect((await call('/api/other')).status).toBe(404);
  });
});
