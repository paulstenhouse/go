// Worker entry used only by vitest: the real routing layer with a stub in
// place of TanStack Start (which needs Vite's build to exist).
import { createApp } from '../src/worker/app';

export const startCalls: { url: string; nonce: string }[] = [];

export const app = createApp({
  startFetch: (request, { context }) => {
    startCalls.push({ url: request.url, nonce: context.nonce });
    const url = new URL(request.url);
    if (url.pathname.startsWith('/_serverFn/')) {
      return new Response('{"ok":true}', { headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(`<!doctype html><html><head><meta property="csp-nonce" content="${context.nonce}"></head><body>admin ${url.pathname}</body></html>`, {
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  },
});

export default { fetch: app.fetch, scheduled: app.scheduled } satisfies ExportedHandler<Env>;
