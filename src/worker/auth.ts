// Authentication: the Bearer JSON API (scripts) and the cookie session login
// used by the admin UI. Both share the same ADMIN_KEY, lockout and limiter.

import { jsonResponse } from './http';
import { checkRateLimit, clearRateLimit, recordFailedAttempt } from './rate-limit';
import { constantTimeEqual, getBearerToken, isAdminKeyConfigured, MIN_ADMIN_KEY_LENGTH } from './security';
import { clearedSessionCookie, createSessionToken, sessionCookie, sessionTtlSeconds } from './session';

export interface AuthFailure {
  status: number;
  error: string;
  errorCode: string;
  retryAfter?: number;
  hint?: string;
}

/**
 * Check config, client IP and rate limits, then compare `key` with ADMIN_KEY.
 * Records failures in the D1 lockout table and clears it on success.
 * `key` null means "no key was sent" (not counted as a failed attempt).
 */
async function checkKey(request: Request, env: Env, key: string | null, missing: AuthFailure): Promise<AuthFailure | null> {
  if (!isAdminKeyConfigured(env)) {
    console.error(`[AUTH] ADMIN_KEY secret is missing or shorter than ${MIN_ADMIN_KEY_LENGTH} characters`);
    return { status: 503, error: 'Admin access is not configured', errorCode: 'ADMIN_KEY_NOT_CONFIGURED' };
  }

  // Cloudflare always sets CF-Connecting-IP. Without it we cannot rate-limit
  // per client, so refuse instead of sharing one bucket between all callers.
  const ip = request.headers.get('CF-Connecting-IP');
  if (!ip) return { status: 400, error: 'Client IP unavailable', errorCode: 'CLIENT_IP_UNAVAILABLE' };

  const limit = await checkRateLimit(env, ip);
  if (limit.blocked) {
    return {
      status: 429,
      error: 'Too many requests. Please try again later.',
      errorCode: 'RATE_LIMIT_EXCEEDED',
      retryAfter: limit.retryAfter,
    };
  }

  if (!key) return missing;

  if (!(await constantTimeEqual(key, env.ADMIN_KEY))) {
    await recordFailedAttempt(env, ip);
    return { status: 401, error: 'Authentication failed', errorCode: 'INVALID_ADMIN_KEY' };
  }

  if (limit.hasRecord) await clearRateLimit(env, ip);
  return null;
}

/** Authenticate a JSON API request: `Authorization: Bearer <ADMIN_KEY>`. */
export function authenticateBearer(request: Request, env: Env): Promise<AuthFailure | null> {
  return checkKey(request, env, getBearerToken(request), {
    status: 401,
    error: 'Authentication required',
    errorCode: 'MISSING_ADMIN_KEY',
    hint: 'Send the admin key in an "Authorization: Bearer <key>" header.',
  });
}

export function authFailureResponse(failure: AuthFailure, extraHeaders: Record<string, string> = {}): Response {
  const { status, retryAfter, ...body } = failure;
  const headers: Record<string, string> = { ...extraHeaders };
  if (retryAfter) headers['Retry-After'] = String(retryAfter);
  return jsonResponse(retryAfter ? { ...body, retryAfter } : body, status, headers);
}

/**
 * Same-origin check for cookie-authenticated state changes. Browsers send
 * Origin on every cross-origin request and on same-origin POSTs; a request
 * with no Origin at all must at least not be a cross-site fetch.
 */
export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get('Origin');
  const self = new URL(request.url).origin;
  if (origin) return origin === self;
  const site = request.headers.get('Sec-Fetch-Site');
  return !site || site === 'same-origin' || site === 'none';
}

async function readKey(request: Request): Promise<string | null> {
  try {
    const body = await request.json<{ key?: unknown }>();
    return body && typeof body.key === 'string' && body.key !== '' ? body.key.trim() : null;
  } catch {
    return null;
  }
}

/** POST /api/session  {"key": "..."} -> sets the session cookie. */
export async function handleLogin(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed', errorCode: 'METHOD_NOT_ALLOWED' }, 405, { Allow: 'POST' });
  }
  // JSON only: a cross-site form cannot send application/json without CORS.
  if (!(request.headers.get('Content-Type') || '').toLowerCase().startsWith('application/json') || !isSameOrigin(request)) {
    return jsonResponse({ error: 'Forbidden', errorCode: 'CROSS_SITE_REQUEST' }, 403);
  }
  const key = await readKey(request);
  const failure = await checkKey(request, env, key, {
    status: 400,
    error: 'Enter the admin key',
    errorCode: 'MISSING_ADMIN_KEY',
  });
  if (failure) return authFailureResponse(failure);

  const { token, payload } = await createSessionToken(env);
  return jsonResponse(
    { ok: true, expiresAt: new Date(payload.exp * 1000).toISOString() },
    200,
    { 'Set-Cookie': sessionCookie(token, sessionTtlSeconds(env)) },
  );
}

/** POST /api/session/logout -> clears the session cookie. */
export function handleLogout(request: Request): Response {
  if (request.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed', errorCode: 'METHOD_NOT_ALLOWED' }, 405, { Allow: 'POST' });
  }
  if (!isSameOrigin(request)) return jsonResponse({ error: 'Forbidden', errorCode: 'CROSS_SITE_REQUEST' }, 403);
  return jsonResponse({ ok: true }, 200, { 'Set-Cookie': clearedSessionCookie() });
}
