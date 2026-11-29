// The Worker's request router. Everything that is not the admin UI is plain
// Worker code: redirects, /health, the Bearer JSON API, login/logout and the
// cron. Only /admin pages and Start server functions reach TanStack Start.
//
// Kept separate from src/server.ts (which wires in the Start handler) so the
// whole routing and security layer is testable in vitest-pool-workers with a
// stub in place of Start.

import { handleAdminApi } from './api';
import { handleLogin, handleLogout } from './auth';
import { adminRedirect, errorMessage, jsonResponse, textResponse } from './http';
import { runMaintenance } from './maintenance';
import { defaultRedirect, handleRedirect, notFoundResponse } from './redirect';
import { createNonce, securityHeaders } from './security';
import { getSession } from './session';

export interface StartRequestContext {
  nonce: string;
}

export type StartFetch = (request: Request, opts: { context: StartRequestContext }) => Response | Promise<Response>;

export interface AppOptions {
  startFetch: StartFetch;
  /** Vite dev server: Start/Vite inject inline scripts without nonces, so no CSP. */
  dev?: boolean;
}

export const LOGIN_PATH = '/admin/login';
export const SERVER_FN_PREFIX = '/_serverFn/';

/** Paths served by TanStack Start (the admin UI and its server functions). */
export function isStartPath(path: string): boolean {
  return path === '/admin' || path.startsWith('/admin/') || path.startsWith(SERVER_FN_PREFIX);
}

/** Only allow post-login redirects back into the admin UI. */
export function safeNext(value: string | null): string {
  if (!value || !value.startsWith('/admin') || value.startsWith('//') || value.includes('\\')) return '/admin';
  if (value === LOGIN_PATH || value.startsWith(`${LOGIN_PATH}?`)) return '/admin';
  return value;
}

export function createApp({ startFetch, dev = false }: AppOptions) {
  async function handleStart(request: Request, env: Env, url: URL): Promise<Response> {
    const path = url.pathname;
    const isServerFn = path.startsWith(SERVER_FN_PREFIX);

    // Page requests are gated here, before any rendering. Server functions
    // check the session themselves (src/server/fns.ts) so client-side
    // navigations get a proper redirect to the login page.
    if (!isServerFn && (request.method === 'GET' || request.method === 'HEAD')) {
      const session = await getSession(request, env);
      const isLogin = path === LOGIN_PATH;
      if (!session && !isLogin) {
        const next = path + url.search;
        return adminRedirect(next === '/admin' ? LOGIN_PATH : `${LOGIN_PATH}?next=${encodeURIComponent(next)}`);
      }
      if (session && isLogin) return adminRedirect(safeNext(url.searchParams.get('next')));
    }

    const nonce = createNonce();
    const response = await startFetch(request, { context: { nonce } });
    const isHtml = (response.headers.get('Content-Type') || '').includes('text/html');
    const out = new Response(response.body, response);
    const headers = isHtml ? securityHeaders('html', nonce) : securityHeaders('api');
    for (const [name, value] of Object.entries(headers)) {
      if (dev && name === 'Content-Security-Policy') continue;
      out.headers.set(name, value);
    }
    return out;
  }

  async function route(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === '/api/admin' || path.startsWith('/api/admin/')) return handleAdminApi(request, env, url);
    if (path === '/api/session') return handleLogin(request, env);
    if (path === '/api/session/logout') return handleLogout(request);
    if (path === '/api' || path.startsWith('/api/')) {
      return jsonResponse({ error: 'Not found', errorCode: 'ENDPOINT_NOT_FOUND' }, 404);
    }

    if (path === '/health') return textResponse('OK', 200, { 'Cache-Control': 'no-store' });

    // The old server-rendered analytics page moved into the admin UI.
    const legacy = /^\/analytics\/([A-Za-z0-9_-]{1,64})$/.exec(path);
    if (legacy) return adminRedirect(`/admin/analytics/${legacy[1]}`);
    if (path === '/analytics' || path.startsWith('/analytics/')) return notFoundResponse();

    if (isStartPath(path)) return handleStart(request, env, url);

    if (path === '/') return defaultRedirect(env);
    return handleRedirect(request, env, url, ctx);
  }

  return {
    async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
      try {
        return await route(request, env, ctx);
      } catch (error) {
        console.error('[FATAL] Unhandled error:', error instanceof Error && error.stack ? error.stack : errorMessage(error));
        return textResponse('Internal Server Error', 500, securityHeaders('api'));
      }
    },

    // Cron trigger (see [triggers] in wrangler.toml).
    async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
      ctx.waitUntil(
        runMaintenance(env).then(
          (result) => console.log('[MAINTENANCE]', JSON.stringify(result)),
          (error) => console.error('[MAINTENANCE] Failed:', errorMessage(error)),
        ),
      );
    },
  };
}
