import { createRouter } from '@tanstack/react-router';
import { getGlobalStartContext } from '@tanstack/react-start';
import { routeTree } from './routeTree.gen';

export function getRouter() {
  // On the server the per-request CSP nonce comes from src/server.ts (request
  // context). Start puts it on every script/style it renders and in a
  // csp-nonce meta tag, which the client router reads back on hydration.
  const nonce = typeof window === 'undefined' ? (getGlobalStartContext() as { nonce?: string } | undefined)?.nonce : undefined;
  return createRouter({
    routeTree,
    scrollRestoration: true,
    defaultPreload: 'intent',
    defaultPreloadStaleTime: 0,
    ssr: nonce ? { nonce } : undefined,
  });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
