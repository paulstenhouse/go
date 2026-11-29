// Worker entry (wrangler.toml `main`). Redirects, /health, the JSON API, login
// and the cron are handled by createApp before anything reaches TanStack
// Start; only /admin pages and Start server functions are passed through.

import handler from '@tanstack/react-start/server-entry';
import { createApp, type StartRequestContext } from './worker/app';

declare module '@tanstack/react-router' {
  interface Register {
    server: { requestContext: StartRequestContext };
  }
}

const app = createApp({
  startFetch: (request, opts) => handler.fetch(request, opts),
  dev: import.meta.env.DEV,
});

export default {
  fetch: app.fetch,
  scheduled: app.scheduled,
} satisfies ExportedHandler<Env>;
