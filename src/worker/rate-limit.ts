import { parsePositiveInt } from './security';

export interface RateLimitResult {
  blocked: boolean;
  retryAfter?: number;
  hasRecord?: boolean;
}

export function rateLimitConfig(env: Env) {
  return {
    maxAttempts: Math.max(1, parsePositiveInt(env.RATE_LIMIT_MAX_ATTEMPTS, 10)),
    windowMinutes: Math.max(1, parsePositiveInt(env.RATE_LIMIT_WINDOW_MINUTES, 15)),
    blockMinutes: Math.max(1, parsePositiveInt(env.RATE_LIMIT_BLOCK_DURATION_MINUTES, 60)),
  };
}

/**
 * Two layers:
 *  1. AUTH_RATE_LIMITER (Workers Rate Limiting binding, optional): caps every
 *     login / Bearer API request per IP over a short period. Not raceable.
 *  2. D1 `rate_limit` table: counts failed key attempts per IP and blocks the
 *     IP for RATE_LIMIT_BLOCK_DURATION_MINUTES after RATE_LIMIT_MAX_ATTEMPTS
 *     failures within RATE_LIMIT_WINDOW_MINUTES. Works without the binding.
 *
 * Fails closed: if the limiter or D1 errors, the request is refused.
 */
export async function checkRateLimit(env: Env, ip: string): Promise<RateLimitResult> {
  if (env.AUTH_RATE_LIMITER) {
    try {
      const { success } = await env.AUTH_RATE_LIMITER.limit({ key: ip });
      if (!success) return { blocked: true, retryAfter: 60 };
    } catch (error) {
      console.error('[RATE_LIMIT] Binding error, failing closed:', error instanceof Error ? error.message : error);
      return { blocked: true, retryAfter: 60 };
    }
  }

  try {
    const record = await env.GO_LINKS.prepare('SELECT blocked_until FROM rate_limit WHERE ip_address = ?1')
      .bind(ip)
      .first<{ blocked_until: string | null }>();
    if (!record) return { blocked: false, hasRecord: false };
    const blockedUntil = record.blocked_until ? Date.parse(record.blocked_until) : NaN;
    const now = Date.now();
    if (Number.isFinite(blockedUntil) && blockedUntil > now) {
      return { blocked: true, retryAfter: Math.ceil((blockedUntil - now) / 1000), hasRecord: true };
    }
    return { blocked: false, hasRecord: true };
  } catch (error) {
    console.error('[RATE_LIMIT] D1 check failed, failing closed:', error instanceof Error ? error.message : error);
    return { blocked: true, retryAfter: 60 };
  }
}

// Single atomic UPSERT: increments (or resets, when the window has expired)
// the counter and sets blocked_until in the same statement, so concurrent
// failures cannot race past the limit.
export async function recordFailedAttempt(env: Env, ip: string): Promise<void> {
  const { maxAttempts, windowMinutes, blockMinutes } = rateLimitConfig(env);
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const windowStart = new Date(nowMs - windowMinutes * 60_000).toISOString();
  const blockUntil = new Date(nowMs + blockMinutes * 60_000).toISOString();
  try {
    const row = await env.GO_LINKS.prepare(`
      INSERT INTO rate_limit (ip_address, failed_attempts, first_attempt_at, last_attempt_at, blocked_until)
      VALUES (?1, 1, ?2, ?2, CASE WHEN 1 >= ?4 THEN ?5 ELSE NULL END)
      ON CONFLICT(ip_address) DO UPDATE SET
        failed_attempts = CASE WHEN rate_limit.first_attempt_at < ?3 THEN 1 ELSE rate_limit.failed_attempts + 1 END,
        first_attempt_at = CASE WHEN rate_limit.first_attempt_at < ?3 THEN ?2 ELSE rate_limit.first_attempt_at END,
        last_attempt_at = ?2,
        blocked_until = CASE
          WHEN (CASE WHEN rate_limit.first_attempt_at < ?3 THEN 1 ELSE rate_limit.failed_attempts + 1 END) >= ?4 THEN ?5
          ELSE rate_limit.blocked_until
        END
      RETURNING failed_attempts
    `).bind(ip, now, windowStart, maxAttempts, blockUntil).first<{ failed_attempts: number }>();
    const attempts = row ? row.failed_attempts : 0;
    console.warn(`[AUTH] Failed attempt ${attempts}/${maxAttempts}${attempts >= maxAttempts ? ' - blocked' : ''}`);
  } catch (error) {
    console.error('[RATE_LIMIT] Failed to record attempt:', error instanceof Error ? error.message : error);
  }
}

export async function clearRateLimit(env: Env, ip: string): Promise<void> {
  try {
    await env.GO_LINKS.prepare('DELETE FROM rate_limit WHERE ip_address = ?1').bind(ip).run();
  } catch (error) {
    console.error('[RATE_LIMIT] Failed to clear rate limit:', error instanceof Error ? error.message : error);
  }
}
