// Click analytics: capture (on redirect, via ctx.waitUntil) and reporting.

import * as uaParserModule from 'ua-parser-js';
import { errorMessage } from './http';
import type { LinkRow, Pagination, Result } from './links';
import { pageParams } from './links';
import { anonymizeIp, parsePositiveInt, sanitizeReferer, utcTimestamp } from './security';

export const UTM_FIELDS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'] as const;
type UtmField = (typeof UTM_FIELDS)[number];

const MAX_UTM_LENGTH = 200;

export function getDeviceType(userAgent: string): string {
  if (!userAgent) return 'unknown';
  const ua = userAgent.toLowerCase();
  if (ua.includes('bot') || ua.includes('crawler') || ua.includes('spider')) return 'bot';
  if (ua.includes('tablet') || ua.includes('ipad')) return 'tablet';
  if (ua.includes('mobile') || ua.includes('android') || ua.includes('iphone')) return 'mobile';
  return 'desktop';
}

export interface ParsedUserAgent {
  browserName: string;
  browserVersion: string;
  osName: string;
  osVersion: string;
}

// ua-parser-js 1.x is a UMD/CommonJS module: depending on the bundler the
// constructor is the named export, the default export, or default.UAParser.
type UAParserCtor = new (ua: string) => { getBrowser(): { name?: string; version?: string }; getOS(): { name?: string; version?: string } };
const uaModule = uaParserModule as unknown as { UAParser?: UAParserCtor; default?: UAParserCtor & { UAParser?: UAParserCtor } };
const UAParser: UAParserCtor | undefined = uaModule.UAParser ?? uaModule.default?.UAParser ?? uaModule.default;

const clip = (value: string | undefined, max: number) => (value || '').slice(0, max);

/** Browser and OS name + version, parsed server-side with ua-parser-js. */
export function parseUserAgent(userAgent: string): ParsedUserAgent {
  if (!userAgent) return { browserName: '', browserVersion: '', osName: '', osVersion: '' };
  try {
    if (!UAParser) throw new Error('ua-parser-js did not load');
    const parser = new UAParser(userAgent);
    const browser = parser.getBrowser();
    const os = parser.getOS();
    return {
      browserName: clip(browser.name, 64),
      browserVersion: clip(browser.version, 32),
      osName: clip(os.name, 64),
      osVersion: clip(os.version, 32),
    };
  } catch (error) {
    console.error('[ANALYTICS] User-Agent parse failed:', errorMessage(error));
    return { browserName: '', browserVersion: '', osName: '', osVersion: '' };
  }
}

/** UTM parameters from the incoming short-link request. */
export function parseUtm(url: URL): Record<UtmField, string> {
  const out = {} as Record<UtmField, string>;
  for (const field of UTM_FIELDS) {
    // Strip control characters; keep the value otherwise as sent.
    // eslint-disable-next-line no-control-regex
    out[field] = (url.searchParams.get(field) || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, MAX_UTM_LENGTH);
  }
  return out;
}

/**
 * The visitor's preferred language: the first language range of
 * Accept-Language (highest q-value wins; ties keep header order), e.g.
 * "en-GB". Only a syntactically valid BCP 47-ish tag is stored.
 */
export function parseLanguage(header: string | null): string {
  if (!header) return '';
  let best = '';
  let bestQ = -1;
  for (const part of header.split(',').slice(0, 20)) {
    const [rawTag, ...params] = part.trim().split(';');
    const tag = rawTag.trim();
    if (!tag || tag === '*' || !/^[A-Za-z]{1,8}(-[A-Za-z0-9]{1,8})*$/.test(tag)) continue;
    let q = 1;
    for (const p of params) {
      const m = /^\s*q\s*=\s*([0-9.]+)\s*$/.exec(p);
      if (m) q = Number(m[1]);
    }
    if (Number.isFinite(q) && q > bestQ) {
      best = tag;
      bestQ = q;
    }
  }
  if (!best) return '';
  // Normalise case: language lower, region upper ("en-gb" -> "en-GB").
  const [lang, ...rest] = best.split('-');
  return [lang.toLowerCase(), ...rest.map((s) => (s.length === 2 ? s.toUpperCase() : s))].join('-').slice(0, 35);
}

interface CfProperties {
  country?: string;
  city?: string;
  region?: string;
  regionCode?: string;
  continent?: string;
  timezone?: string;
  asn?: number;
  asOrganization?: string;
  colo?: string;
  httpProtocol?: string;
  tlsVersion?: string;
  verifiedBotCategory?: string;
  clientTcpRtt?: number;
}

/** Record one click. Never throws: analytics must never break the redirect. */
export async function trackClick(request: Request, env: Env, link: Pick<LinkRow, 'id'>): Promise<void> {
  try {
    const cf = ((request as { cf?: CfProperties }).cf || {}) as CfProperties;
    const url = new URL(request.url);
    const userAgent = (request.headers.get('User-Agent') || '').slice(0, 512);
    const referer = sanitizeReferer(request.headers.get('Referer') || '');
    const ip = await anonymizeIp(request.headers.get('CF-Connecting-IP') || '', env.IP_HASH_SALT);
    const ua = parseUserAgent(userAgent);
    const utm = parseUtm(url);
    const language = parseLanguage(request.headers.get('Accept-Language'));

    // Deliberately not stored: full IP, latitude, longitude, postal code.
    // Timestamps are real UTC (ISO 8601).
    await env.GO_LINKS.prepare(`
      INSERT INTO analytics (
        link_id, ip_address, user_agent, referer, country, city,
        region, region_code, continent, timezone,
        asn, as_organization, colo,
        http_protocol, tls_version, bot_category, device_type, client_tcp_rtt,
        timestamp,
        browser_name, browser_version, os_name, os_version,
        utm_source, utm_medium, utm_campaign, utm_term, utm_content, language
      ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19,
        ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29)
    `).bind(
      link.id,
      ip,
      userAgent,
      referer,
      cf.country || '',
      cf.city || '',
      cf.region || '',
      cf.regionCode || '',
      cf.continent || '',
      cf.timezone || '',
      cf.asn || null,
      cf.asOrganization || '',
      cf.colo || '',
      cf.httpProtocol || '',
      cf.tlsVersion || '',
      cf.verifiedBotCategory || '',
      getDeviceType(userAgent),
      cf.clientTcpRtt || null,
      utcTimestamp(),
      ua.browserName,
      ua.browserVersion,
      ua.osName,
      ua.osVersion,
      utm.utm_source,
      utm.utm_medium,
      utm.utm_campaign,
      utm.utm_term,
      utm.utm_content,
      language,
    ).run();
  } catch (error) {
    console.error('[ANALYTICS] Tracking failed:', errorMessage(error));
  }
}

// ---------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------

export interface AnalyticsRow {
  id: number;
  timestamp: string;
  country: string | null;
  city: string | null;
  region: string | null;
  device_type: string | null;
  browser_name: string | null;
  browser_version: string | null;
  os_name: string | null;
  os_version: string | null;
  referer: string | null;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  language: string | null;
  colo: string | null;
  as_organization: string | null;
  bot_category: string | null;
}

export interface BreakdownItem {
  label: string;
  count: number;
}

export interface LinkAnalytics {
  link: LinkRow;
  rangeDays: number;
  since: string;
  totals: {
    clicks: number; // lifetime counter on the link
    trackedClicks: number; // analytics rows in range
    uniqueVisitors: number;
    countries: number;
    last24h: number;
  };
  series: { day: string; count: number }[];
  breakdowns: Record<
    'country' | 'city' | 'device' | 'browser' | 'os' | 'referrer' | 'utmSource' | 'utmCampaign' | 'language' | 'colo',
    BreakdownItem[]
  >;
  recent: AnalyticsRow[];
}

export const RANGE_OPTIONS = [7, 30, 90] as const;

const BREAKDOWN_SQL: Record<Exclude<keyof LinkAnalytics['breakdowns'], 'referrer'>, string> = {
  country: 'country',
  city: "CASE WHEN city IS NULL OR city = '' THEN '' ELSE city || CASE WHEN country IS NOT NULL AND country != '' THEN ', ' || country ELSE '' END END",
  device: 'device_type',
  browser: 'browser_name',
  os: 'os_name',
  utmSource: 'utm_source',
  utmCampaign: 'utm_campaign',
  language: 'language',
  colo: 'colo',
};

const BREAKDOWN_LIMIT = 8;

function refererHost(referer: string): string {
  try {
    return new URL(referer).hostname;
  } catch {
    return '';
  }
}

/** Group rows into a top-N list; empty labels become "(none)" / "Direct". */
function topN(rows: { label: string | null; n: number }[], emptyLabel: string): BreakdownItem[] {
  const merged = new Map<string, number>();
  for (const r of rows) {
    const label = r.label && r.label.trim() ? r.label : emptyLabel;
    merged.set(label, (merged.get(label) || 0) + Number(r.n));
  }
  return [...merged.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    .slice(0, BREAKDOWN_LIMIT);
}

export async function getLinkAnalytics(
  env: Env,
  shortCode: string,
  daysValue: unknown,
  nowMs = Date.now(),
): Promise<Result<LinkAnalytics>> {
  try {
    const link = await env.GO_LINKS.prepare('SELECT * FROM links WHERE short_code = ?1').bind(shortCode).first<LinkRow>();
    if (!link) return { ok: false, failure: { status: 404, error: 'Link not found', errorCode: 'LINK_NOT_FOUND' } };

    const requested = parsePositiveInt(daysValue, 30);
    const rangeDays = (RANGE_OPTIONS as readonly number[]).includes(requested) ? requested : 30;
    // Day-aligned (UTC) start so the series has exactly rangeDays buckets.
    const today = new Date(nowMs);
    today.setUTCHours(0, 0, 0, 0);
    const since = new Date(today.getTime() - (rangeDays - 1) * 86_400_000).toISOString();
    const dayAgo = new Date(nowMs - 86_400_000).toISOString();
    const db = env.GO_LINKS;
    const W = 'link_id = ?1 AND timestamp >= ?2';

    const breakdownKeys = Object.keys(BREAKDOWN_SQL) as (keyof typeof BREAKDOWN_SQL)[];
    const statements = [
      db.prepare(`SELECT COUNT(*) AS clicks,
          COUNT(DISTINCT CASE WHEN ip_address IS NOT NULL AND ip_address != '' THEN ip_address END) AS visitors,
          COUNT(DISTINCT CASE WHEN country IS NOT NULL AND country != '' THEN country END) AS countries,
          SUM(CASE WHEN timestamp >= ?3 THEN 1 ELSE 0 END) AS last24h
        FROM analytics WHERE ${W}`).bind(link.id, since, dayAgo),
      db.prepare(`SELECT substr(timestamp, 1, 10) AS day, COUNT(*) AS n FROM analytics WHERE ${W} GROUP BY day ORDER BY day`)
        .bind(link.id, since),
      db.prepare(`SELECT referer AS label, COUNT(*) AS n FROM analytics WHERE ${W} GROUP BY referer`).bind(link.id, since),
      db.prepare(`SELECT id, timestamp, country, city, region, device_type, browser_name, browser_version, os_name, os_version,
          referer, utm_source, utm_medium, utm_campaign, language, colo, as_organization, bot_category
        FROM analytics WHERE link_id = ?1 ORDER BY timestamp DESC, id DESC LIMIT 50`).bind(link.id),
      ...breakdownKeys.map((key) =>
        db.prepare(`SELECT ${BREAKDOWN_SQL[key]} AS label, COUNT(*) AS n FROM analytics WHERE ${W}
          GROUP BY label ORDER BY n DESC LIMIT ${BREAKDOWN_LIMIT + 1}`).bind(link.id, since),
      ),
    ];
    const [totalsRes, seriesRes, refRes, recentRes, ...breakdownRes] = await db.batch(statements);

    const t = (totalsRes.results[0] || {}) as { clicks?: number; visitors?: number; countries?: number; last24h?: number };
    const byDay = new Map((seriesRes.results as { day: string; n: number }[]).map((r) => [r.day, Number(r.n)]));
    const series: { day: string; count: number }[] = [];
    for (let i = 0; i < rangeDays; i++) {
      const day = new Date(today.getTime() - (rangeDays - 1 - i) * 86_400_000).toISOString().slice(0, 10);
      series.push({ day, count: byDay.get(day) || 0 });
    }

    const emptyLabels: Record<keyof typeof BREAKDOWN_SQL, string> = {
      country: 'Unknown',
      city: 'Unknown',
      device: 'Unknown',
      browser: 'Unknown',
      os: 'Unknown',
      utmSource: '(none)',
      utmCampaign: '(none)',
      language: 'Unknown',
      colo: 'Unknown',
    };
    const breakdowns = {} as LinkAnalytics['breakdowns'];
    breakdownKeys.forEach((key, i) => {
      breakdowns[key] = topN(breakdownRes[i].results as { label: string | null; n: number }[], emptyLabels[key]);
    });
    breakdowns.referrer = topN(
      (refRes.results as { label: string | null; n: number }[]).map((r) => ({ label: refererHost(r.label || ''), n: r.n })),
      'Direct / none',
    );

    return {
      ok: true,
      data: {
        link,
        rangeDays,
        since,
        totals: {
          clicks: Number(link.click_count) || 0,
          trackedClicks: Number(t.clicks) || 0,
          uniqueVisitors: Number(t.visitors) || 0,
          countries: Number(t.countries) || 0,
          last24h: Number(t.last24h) || 0,
        },
        series,
        breakdowns,
        recent: recentRes.results as unknown as AnalyticsRow[],
      },
    };
  } catch (error) {
    console.error('[ANALYTICS] Failed to load analytics:', errorMessage(error));
    return { ok: false, failure: { status: 500, error: 'Error loading analytics', errorCode: 'DB_QUERY_FAILED' } };
  }
}

/** Raw analytics rows for the Bearer API (unchanged from the old Worker). */
export async function listAnalytics(env: Env, url: URL): Promise<Result<{ analytics: unknown[]; pagination: Pagination; filters: Record<string, string | null> }>> {
  try {
    const { page, limit, offset } = pageParams(url.searchParams.get('page'), url.searchParams.get('limit'), 50, 200);
    const filters = {
      linkId: url.searchParams.get('linkId'),
      country: url.searchParams.get('country'),
      dateFrom: url.searchParams.get('dateFrom'),
      dateTo: url.searchParams.get('dateTo'),
    };
    const conditions: string[] = [];
    const params: unknown[] = [];
    const add = (sql: string, value: unknown) => {
      params.push(value);
      conditions.push(sql.replace('?', `?${params.length}`));
    };
    if (filters.linkId) add('a.link_id = ?', Number.parseInt(filters.linkId, 10) || 0);
    if (filters.country) add('a.country = ?', filters.country);
    if (filters.dateFrom) add('a.timestamp >= ?', filters.dateFrom);
    if (filters.dateTo) add('a.timestamp <= ?', filters.dateTo);
    const where = conditions.length ? ` WHERE ${conditions.join(' AND ')}` : '';
    const n = params.length;
    const [analyticsResult, countResult] = await Promise.all([
      env.GO_LINKS.prepare(`
        SELECT a.*, l.short_code, l.destination_url
        FROM analytics a JOIN links l ON a.link_id = l.id${where}
        ORDER BY a.timestamp DESC LIMIT ?${n + 1} OFFSET ?${n + 2}
      `).bind(...params, limit, offset).all(),
      env.GO_LINKS.prepare(`SELECT COUNT(*) as total FROM analytics a JOIN links l ON a.link_id = l.id${where}`)
        .bind(...params)
        .first<{ total: number }>(),
    ]);
    const total = countResult?.total ?? 0;
    return {
      ok: true,
      data: {
        analytics: analyticsResult.results,
        pagination: { page, limit, total, pages: Math.ceil(total / limit) },
        filters: {
          linkId: filters.linkId || null,
          country: filters.country || null,
          dateFrom: filters.dateFrom || null,
          dateTo: filters.dateTo || null,
        },
      },
    };
  } catch (error) {
    console.error('[API] Failed to fetch analytics:', errorMessage(error));
    return { ok: false, failure: { status: 500, error: 'Internal server error', errorCode: 'DB_QUERY_FAILED' } };
  }
}
