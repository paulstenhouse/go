// Bearer-token JSON API under /api/admin/* (for scripts). Same endpoints and
// response shapes as the previous Worker.

import { listAnalytics } from './analytics';
import { authenticateBearer, authFailureResponse } from './auth';
import { jsonResponse } from './http';
import { createLink, deleteLink, listLinks, resetLinkStats, updateLink, type Result } from './links';

function methodNotAllowed(): Response {
  return jsonResponse({ error: 'Method not allowed', errorCode: 'METHOD_NOT_ALLOWED' }, 405);
}

async function readJsonBody(request: Request): Promise<unknown> {
  try {
    const body = await request.json();
    return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}

function respond<T>(result: Result<T>, shape: (data: T) => unknown): Response {
  if (!result.ok) {
    const { status, ...body } = result.failure;
    return jsonResponse(body, status);
  }
  return jsonResponse(shape(result.data));
}

export async function handleAdminApi(request: Request, env: Env, url: URL): Promise<Response> {
  const failure = await authenticateBearer(request, env);
  if (failure) return authFailureResponse(failure);

  const path = url.pathname;
  const method = request.method;
  let match: RegExpExecArray | null;

  if (path === '/api/admin/links') {
    if (method === 'GET') {
      return respond(
        await listLinks(env, {
          page: url.searchParams.get('page'),
          limit: url.searchParams.get('limit'),
          search: url.searchParams.get('search'),
        }),
        (d) => d,
      );
    }
    if (method === 'POST') {
      return respond(await createLink(env, await readJsonBody(request)), (d) => ({ ...d, message: 'Link created successfully' }));
    }
    return methodNotAllowed();
  }

  if ((match = /^\/api\/admin\/links\/(\d+)\/reset$/.exec(path))) {
    if (method === 'POST') {
      return respond(await resetLinkStats(env, Number(match[1])), (d) => ({ message: 'Link statistics reset successfully', ...d }));
    }
    return methodNotAllowed();
  }

  if ((match = /^\/api\/admin\/links\/(\d+)$/.exec(path))) {
    const id = Number(match[1]);
    if (method === 'PUT') {
      return respond(await updateLink(env, id, await readJsonBody(request)), (d) => ({ message: 'Link updated successfully', ...d }));
    }
    if (method === 'DELETE') return respond(await deleteLink(env, id), (d) => ({ message: 'Link deleted successfully', ...d }));
    return methodNotAllowed();
  }

  if (path === '/api/admin/analytics') {
    if (method === 'GET') return respond(await listAnalytics(env, url), (d) => d);
    return methodNotAllowed();
  }

  return jsonResponse({ error: 'Not found', errorCode: 'ENDPOINT_NOT_FOUND' }, 404);
}
