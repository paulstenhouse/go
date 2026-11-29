// Link management. Used by the Bearer JSON API and by the admin UI's server
// functions, so both enforce exactly the same validation.

import { errorMessage } from './http';
import { MAX_NOTES_LENGTH, parsePositiveInt, validateDestinationUrl, validateShortCode } from './security';

export interface LinkRow {
  id: number;
  short_code: string;
  destination_url: string;
  created_at: string;
  created_by: string | null;
  click_count: number;
  last_clicked: string | null;
  notes: string | null;
}

export interface Pagination {
  page: number;
  limit: number;
  total: number;
  pages: number;
}

export type ServiceError = { status: number; error: string; errorCode: string; [extra: string]: unknown };
export type Result<T> = { ok: true; data: T } | { ok: false; failure: ServiceError };

const ok = <T,>(data: T): Result<T> => ({ ok: true, data });
const fail = (status: number, error: string, errorCode: string, extra: Record<string, unknown> = {}): Result<never> => ({
  ok: false,
  failure: { status, error, errorCode, ...extra },
});

function dbFailure(errorCode: string, error: unknown, context: string): Result<never> {
  console.error(`[API] ${context}:`, errorMessage(error));
  return fail(500, 'Internal server error', errorCode);
}

export function pageParams(pageValue: unknown, limitValue: unknown, defaultLimit: number, maxLimit: number) {
  const page = Math.max(1, parsePositiveInt(pageValue, 1));
  const limit = Math.min(Math.max(1, parsePositiveInt(limitValue, defaultLimit)), maxLimit);
  return { page, limit, offset: (page - 1) * limit };
}

function validateNotes(notes: unknown): { valid: true; value: string | null } | { valid: false; error: string; errorCode: string } {
  if (notes === undefined || notes === null || notes === '') return { valid: true, value: null };
  if (typeof notes !== 'string') return { valid: false, error: 'Notes must be a string', errorCode: 'INVALID_NOTES' };
  if (notes.length > MAX_NOTES_LENGTH) {
    return { valid: false, error: `Notes must be at most ${MAX_NOTES_LENGTH} characters`, errorCode: 'INVALID_NOTES' };
  }
  return { valid: true, value: notes };
}

export interface LinkInput {
  shortCode: string;
  destinationUrl: string;
  notes: string | null;
  notesProvided: boolean;
}

export function validateLinkInput(body: unknown): Result<LinkInput> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return fail(400, 'Request body must be a JSON object', 'INVALID_JSON');
  }
  const { shortCode, destinationUrl, notes } = body as Record<string, unknown>;
  if (!shortCode || !destinationUrl) {
    return fail(400, 'Missing required fields', 'MISSING_FIELDS', {
      missing: [!shortCode ? 'shortCode' : null, !destinationUrl ? 'destinationUrl' : null].filter(Boolean),
    });
  }
  const code = validateShortCode(shortCode);
  if (!code.valid) return fail(400, code.error, code.errorCode);
  const dest = validateDestinationUrl(destinationUrl);
  if (!dest.valid) return fail(400, dest.error, dest.errorCode);
  const n = validateNotes(notes);
  if (!n.valid) return fail(400, n.error, n.errorCode);
  return ok({
    shortCode: shortCode as string,
    destinationUrl: dest.url,
    notes: n.value,
    notesProvided: (body as Record<string, unknown>).notes !== undefined,
  });
}

function isUniqueViolation(error: unknown): boolean {
  return /UNIQUE constraint failed/i.test(errorMessage(error));
}

const conflict = (shortCode: string) => fail(409, `Short code "${shortCode}" already exists`, 'SHORTCODE_ALREADY_EXISTS');
const notFound = () => fail(404, 'Link not found', 'LINK_NOT_FOUND');

export async function listLinks(
  env: Env,
  opts: { page?: unknown; limit?: unknown; search?: string | null },
): Promise<Result<{ links: LinkRow[]; pagination: Pagination }>> {
  try {
    const { page, limit, offset } = pageParams(opts.page, opts.limit, 20, 100);
    const search = (opts.search || '').trim();
    let where = '';
    const params: unknown[] = [];
    if (search) {
      // Escape LIKE wildcards so a search for "_" or "%" is literal.
      where = " WHERE short_code LIKE ?1 ESCAPE '\\' OR destination_url LIKE ?1 ESCAPE '\\' OR notes LIKE ?1 ESCAPE '\\'";
      params.push(`%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    }
    const n = params.length;
    const [linksResult, countResult] = await Promise.all([
      env.GO_LINKS.prepare(`SELECT * FROM links${where} ORDER BY created_at DESC, id DESC LIMIT ?${n + 1} OFFSET ?${n + 2}`)
        .bind(...params, limit, offset)
        .all<LinkRow>(),
      env.GO_LINKS.prepare(`SELECT COUNT(*) as total FROM links${where}`).bind(...params).first<{ total: number }>(),
    ]);
    const total = countResult?.total ?? 0;
    return ok({ links: linksResult.results, pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
  } catch (error) {
    return dbFailure('DB_QUERY_FAILED', error, 'Failed to fetch links');
  }
}

export async function getLinkByCode(env: Env, shortCode: string): Promise<LinkRow | null> {
  return env.GO_LINKS.prepare('SELECT * FROM links WHERE short_code = ?1').bind(shortCode).first<LinkRow>();
}

export async function createLink(env: Env, body: unknown) {
  const input = validateLinkInput(body);
  if (!input.ok) return input;
  const { shortCode, destinationUrl, notes } = input.data;
  try {
    const existing = await env.GO_LINKS.prepare('SELECT id FROM links WHERE short_code = ?1').bind(shortCode).first();
    if (existing) return conflict(shortCode);
    // Store the normalised URL (new URL(x).href), never the raw input.
    const result = await env.GO_LINKS.prepare('INSERT INTO links (short_code, destination_url, notes) VALUES (?1, ?2, ?3)')
      .bind(shortCode, destinationUrl, notes)
      .run();
    console.log(`[API] Created link ID ${result.meta.last_row_id}`);
    return ok({ id: Number(result.meta.last_row_id), shortCode, destinationUrl, notes, url: `/${shortCode}` });
  } catch (error) {
    if (isUniqueViolation(error)) return conflict(shortCode);
    return dbFailure('DB_INSERT_FAILED', error, 'Failed to create link');
  }
}

export async function updateLink(env: Env, linkId: number, body: unknown) {
  const input = validateLinkInput(body);
  if (!input.ok) return input;
  const { shortCode, destinationUrl, notes, notesProvided } = input.data;
  try {
    const existing = await env.GO_LINKS.prepare('SELECT id FROM links WHERE short_code = ?1 AND id != ?2')
      .bind(shortCode, linkId)
      .first();
    if (existing) return conflict(shortCode);
    const result = notesProvided
      ? await env.GO_LINKS.prepare('UPDATE links SET short_code = ?1, destination_url = ?2, notes = ?3 WHERE id = ?4')
          .bind(shortCode, destinationUrl, notes, linkId)
          .run()
      : await env.GO_LINKS.prepare('UPDATE links SET short_code = ?1, destination_url = ?2 WHERE id = ?3')
          .bind(shortCode, destinationUrl, linkId)
          .run();
    if (result.meta.changes === 0) return notFound();
    console.log(`[API] Updated link ID ${linkId}`);
    return ok({ id: linkId, shortCode, destinationUrl });
  } catch (error) {
    if (isUniqueViolation(error)) return conflict(shortCode);
    return dbFailure('DB_UPDATE_FAILED', error, 'Failed to update link');
  }
}

export async function deleteLink(env: Env, linkId: number) {
  try {
    // Delete analytics explicitly: SQLite only cascades when foreign keys
    // are enforced for the connection.
    const [, result] = await env.GO_LINKS.batch([
      env.GO_LINKS.prepare('DELETE FROM analytics WHERE link_id = ?1').bind(linkId),
      env.GO_LINKS.prepare('DELETE FROM links WHERE id = ?1').bind(linkId),
    ]);
    if (result.meta.changes === 0) return notFound();
    console.log(`[API] Deleted link ID ${linkId}`);
    return ok({ id: linkId });
  } catch (error) {
    return dbFailure('DB_DELETE_FAILED', error, 'Failed to delete link');
  }
}

export async function resetLinkStats(env: Env, linkId: number) {
  try {
    const linkResult = await env.GO_LINKS.prepare('UPDATE links SET click_count = 0, last_clicked = NULL WHERE id = ?1')
      .bind(linkId)
      .run();
    if (linkResult.meta.changes === 0) return notFound();
    const analyticsResult = await env.GO_LINKS.prepare('DELETE FROM analytics WHERE link_id = ?1').bind(linkId).run();
    return ok({ id: linkId, analyticsRecordsDeleted: analyticsResult.meta.changes });
  } catch (error) {
    return dbFailure('DB_RESET_FAILED', error, 'Failed to reset link statistics');
  }
}
