// Short-link redirects. Plain Worker code: never touches React or Start.

import { trackClick } from './analytics';
import { errorMessage, redirectResponse, textResponse } from './http';

export function defaultRedirect(env: Env): Response {
  return redirectResponse(env.DEFAULT_REDIRECT || 'https://www.example.com');
}

/** Append the incoming query only when the destination has none of its own. */
export function buildDestination(destination: string, search: string): string {
  if (!search) return destination;
  try {
    const target = new URL(destination);
    if (target.search) return destination; // destination's own query wins
    target.search = search;
    return target.href;
  } catch {
    return destination;
  }
}

export function notFoundResponse(): Response {
  return textResponse(
    'Short link not found.\n\nThis short link does not exist. Please check the URL and try again.',
    404,
    { 'Cache-Control': 'no-store' },
  );
}

export async function handleRedirect(request: Request, env: Env, url: URL, ctx: ExecutionContext): Promise<Response> {
  const shortCode = url.pathname.slice(1);
  if (!shortCode) return defaultRedirect(env);
  if (shortCode.length > 256 || shortCode.includes('/')) return notFoundResponse();

  try {
    // Case-sensitive: SQLite "=" on TEXT uses BINARY collation.
    const link = await env.GO_LINKS.prepare('SELECT id, destination_url FROM links WHERE short_code = ?1')
      .bind(shortCode)
      .first<{ id: number; destination_url: string }>();
    if (!link) return notFoundResponse();

    // Record the click after responding; failures are logged, never surfaced.
    // Wrapped in async functions so even a synchronous throw cannot escape.
    const work = Promise.all([
      trackClick(request, env, link),
      (async () =>
        env.GO_LINKS.prepare('UPDATE links SET click_count = click_count + 1, last_clicked = CURRENT_TIMESTAMP WHERE id = ?1')
          .bind(link.id)
          .run())(),
    ]).catch((error) => console.error('[REDIRECT] Click tracking failed:', errorMessage(error)));
    ctx.waitUntil(work);

    return redirectResponse(buildDestination(link.destination_url, url.search));
  } catch (error) {
    console.error('[REDIRECT] Error processing redirect:', errorMessage(error));
    return textResponse(
      'Service Error\n\nAn error occurred while processing your request. Please try again later.\n\nError Code: REDIRECT_FAILED',
      500,
      { 'Cache-Control': 'no-store' },
    );
  }
}
