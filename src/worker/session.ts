// Admin session cookie: a stateless, HMAC-signed token.
//
//   __Host-go_session = base64url(JSON {v, iat, exp}) "." base64url(HMAC-SHA256)
//
// The HMAC key is derived from ADMIN_KEY with HKDF, so no extra secret is
// needed and rotating ADMIN_KEY invalidates every session. The cookie is
// HttpOnly, Secure, SameSite=Strict and host-only (__Host- prefix).

import { isAdminKeyConfigured, parsePositiveInt } from './security';

export const SESSION_COOKIE = '__Host-go_session';
const SESSION_VERSION = 1;
const encoder = new TextEncoder();

export interface SessionPayload {
  v: number;
  iat: number; // seconds since epoch
  exp: number; // seconds since epoch
}

function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64url(value: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) return null;
  try {
    const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4));
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

const keyCache = new Map<string, Promise<CryptoKey>>();

function sessionKey(adminKey: string): Promise<CryptoKey> {
  let key = keyCache.get(adminKey);
  if (!key) {
    key = (async () => {
      const material = await crypto.subtle.importKey('raw', encoder.encode(adminKey), 'HKDF', false, ['deriveKey']);
      return crypto.subtle.deriveKey(
        { name: 'HKDF', hash: 'SHA-256', salt: encoder.encode('go.kardoe.com'), info: encoder.encode('admin-session-v1') },
        material,
        { name: 'HMAC', hash: 'SHA-256', length: 256 },
        false,
        ['sign', 'verify'],
      );
    })();
    keyCache.clear(); // only ever keep the current key
    keyCache.set(adminKey, key);
  }
  return key;
}

export function sessionTtlSeconds(env: Env): number {
  const hours = parsePositiveInt(env.SESSION_TTL_HOURS, 12);
  return Math.max(1, Math.min(hours, 24 * 30)) * 3600;
}

export async function createSessionToken(env: Env, nowMs = Date.now()): Promise<{ token: string; payload: SessionPayload }> {
  if (!isAdminKeyConfigured(env)) throw new Error('ADMIN_KEY is not configured');
  const iat = Math.floor(nowMs / 1000);
  const payload: SessionPayload = { v: SESSION_VERSION, iat, exp: iat + sessionTtlSeconds(env) };
  const body = base64url(encoder.encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign('HMAC', await sessionKey(env.ADMIN_KEY), encoder.encode(body));
  return { token: `${body}.${base64url(new Uint8Array(sig))}`, payload };
}

/** Returns the payload of a valid, unexpired token, else null. */
export async function verifySessionToken(env: Env, token: string | null | undefined, nowMs = Date.now()): Promise<SessionPayload | null> {
  if (!token || token.length > 512 || !isAdminKeyConfigured(env)) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sigText] = parts;
  const sig = fromBase64url(sigText);
  if (!sig || sig.length !== 32) return null;
  // crypto.subtle.verify compares in constant time.
  const ok = await crypto.subtle.verify('HMAC', await sessionKey(env.ADMIN_KEY), sig, encoder.encode(body));
  if (!ok) return null;
  const json = fromBase64url(body);
  if (!json) return null;
  let payload: SessionPayload;
  try {
    payload = JSON.parse(new TextDecoder().decode(json));
  } catch {
    return null;
  }
  if (!payload || payload.v !== SESSION_VERSION || typeof payload.exp !== 'number' || typeof payload.iat !== 'number') return null;
  const now = Math.floor(nowMs / 1000);
  if (payload.exp <= now) return null;
  // Refuse tokens issued in the future or living longer than the current TTL.
  if (payload.iat > now + 60 || payload.exp - payload.iat > sessionTtlSeconds(env)) return null;
  return payload;
}

export function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get('Cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

export async function getSession(request: Request, env: Env): Promise<SessionPayload | null> {
  return verifySessionToken(env, readCookie(request, SESSION_COOKIE));
}

export function sessionCookie(token: string, maxAgeSeconds: number): string {
  return `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=Strict`;
}

export function clearedSessionCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`;
}
