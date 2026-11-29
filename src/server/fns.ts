// Server functions for the admin UI. Every one runs `requireSession` first
// (each createServerFn chain is written out in full: Start's compiler needs it):
// the signed session cookie is verified on the server for each call, and a
// missing or expired session redirects to the login page.

import { redirect } from '@tanstack/react-router';
import { createMiddleware, createServerFn } from '@tanstack/react-start';
import { getRequest } from '@tanstack/react-start/server';
import { env } from 'cloudflare:workers';
import { getLinkAnalytics } from '../worker/analytics';
import { createLink, deleteLink, listLinks, resetLinkStats, updateLink, type Result } from '../worker/links';
import { getSession } from '../worker/session';

const requireSession = createMiddleware({ type: 'function' }).server(async ({ next }) => {
  const session = await getSession(getRequest(), env);
  if (!session) throw redirect({ to: '/admin/login' });
  return next({ context: { session } });
});

/** Turn a service failure into an Error the UI can show. */
function unwrap<T>(result: Result<T>): T {
  if (result.ok) return result.data;
  throw new Error(result.failure.error);
}

function asObject(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid input');
  return input as Record<string, unknown>;
}

function asId(value: unknown): number {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Invalid link id');
  return id;
}

export const getAdminInfo = createServerFn({ method: 'GET' })
  .middleware([requireSession])
  .handler(async ({ context }) => ({
  expiresAt: new Date(context.session.exp * 1000).toISOString(),
  timeZone: env.DEFAULT_TIMEZONE || 'UTC',
  origin: new URL(getRequest().url).origin,
}));

export const fetchLinks = createServerFn({ method: 'GET' })
  .middleware([requireSession])
  .validator((input: { page?: number; search?: string }) => {
    const o = asObject(input);
    return {
      page: typeof o.page === 'number' ? o.page : 1,
      search: typeof o.search === 'string' ? o.search.slice(0, 200) : '',
    };
  })
  .handler(async ({ data }) => unwrap(await listLinks(env, { page: data.page, limit: 20, search: data.search })));

export const fetchLinkAnalytics = createServerFn({ method: 'GET' })
  .middleware([requireSession])
  .validator((input: { code: string; days?: number }) => {
    const o = asObject(input);
    if (typeof o.code !== 'string' || o.code.length > 256) throw new Error('Invalid short code');
    return { code: o.code, days: typeof o.days === 'number' ? o.days : 30 };
  })
  .handler(async ({ data }) => {
    const result = await getLinkAnalytics(env, data.code, data.days);
    if (!result.ok && result.failure.status === 404) return null;
    return unwrap(result);
  });

type LinkInput = { shortCode: string; destinationUrl: string; notes?: string | null };

function linkInput(input: unknown): LinkInput {
  const o = asObject(input);
  return {
    shortCode: typeof o.shortCode === 'string' ? o.shortCode.trim() : '',
    destinationUrl: typeof o.destinationUrl === 'string' ? o.destinationUrl.trim() : '',
    notes: typeof o.notes === 'string' ? o.notes : null,
  };
}

export const createLinkFn = createServerFn({ method: 'POST' })
  .middleware([requireSession])
  .validator((input: LinkInput) => linkInput(input))
  .handler(async ({ data }) => unwrap(await createLink(env, data)));

export const updateLinkFn = createServerFn({ method: 'POST' })
  .middleware([requireSession])
  .validator((input: LinkInput & { id: number }) => ({ ...linkInput(input), id: asId(asObject(input).id) }))
  .handler(async ({ data }) => {
    const { id, ...body } = data;
    return unwrap(await updateLink(env, id, body));
  });

export const deleteLinkFn = createServerFn({ method: 'POST' })
  .middleware([requireSession])
  .validator((input: { id: number }) => ({ id: asId(asObject(input).id) }))
  .handler(async ({ data }) => unwrap(await deleteLink(env, data.id)));

export const resetLinkStatsFn = createServerFn({ method: 'POST' })
  .middleware([requireSession])
  .validator((input: { id: number }) => ({ id: asId(asObject(input).id) }))
  .handler(async ({ data }) => unwrap(await resetLinkStats(env, data.id)));
