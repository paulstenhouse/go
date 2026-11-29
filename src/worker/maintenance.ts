import { rateLimitConfig } from './rate-limit';
import { parsePositiveInt } from './security';

/** Daily cron: analytics retention and rate_limit pruning. */
export async function runMaintenance(env: Env, nowMs = Date.now()) {
  const result = { analyticsDeleted: 0, rateLimitDeleted: 0 };
  // ANALYTICS_RETENTION_DAYS = "0" keeps analytics forever.
  const retentionDays = parsePositiveInt(env.ANALYTICS_RETENTION_DAYS, 90);
  if (retentionDays > 0) {
    const cutoff = new Date(nowMs - retentionDays * 86_400_000).toISOString();
    const r = await env.GO_LINKS.prepare('DELETE FROM analytics WHERE timestamp < ?1').bind(cutoff).run();
    result.analyticsDeleted = r.meta.changes;
  }
  const { windowMinutes } = rateLimitConfig(env);
  const now = new Date(nowMs).toISOString();
  const windowCutoff = new Date(nowMs - windowMinutes * 60_000).toISOString();
  const r = await env.GO_LINKS.prepare(
    'DELETE FROM rate_limit WHERE last_attempt_at < ?1 AND (blocked_until IS NULL OR blocked_until < ?2)',
  ).bind(windowCutoff, now).run();
  result.rateLimitDeleted = r.meta.changes;
  return result;
}
