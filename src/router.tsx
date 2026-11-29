import { createRouter } from '@tanstack/react-router';
import { getGlobalStartContext } from '@tanstack/react-start';
import { routeTree } from './routeTree.gen';

function serverNonce(): string | undefined {
  try {
    return (getGlobalStartContext() as { nonce?: string } | undefined)?.nonce;
  } catch {
    // Start also builds a router outside the request context, e.g. to
    // serialise a redirect thrown by a server function. Nothing is rendered
    // there, so no nonce is needed.
    return undefined;
  }
}

export function getRouter() {
  // On the server the per-request CSP nonce comes from src/server.ts (request
  // context). Start puts it on every script/style it renders and in a
  // csp-nonce meta tag, which the client router reads back on hydration.
  const nonce = typeof window === 'undefined' ? serverNonce() : undefined;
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
