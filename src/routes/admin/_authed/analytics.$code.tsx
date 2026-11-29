import { createFileRoute, Link, notFound, useNavigate } from '@tanstack/react-router';
import { Button, toast } from '@kardoe/ui';
import { ArrowLeft, Copy, ExternalLink } from 'lucide-react';
import { Breakdown } from '../../../components/Breakdown';
import { ClicksChart } from '../../../components/ClicksChart';
import { copyText, formatDateTime, formatNumber } from '../../../lib/format';
import { fetchLinkAnalytics } from '../../../server/fns';
import { RANGE_OPTIONS } from '../../../worker/analytics';
import { safeHref } from '../../../worker/security';

export const Route = createFileRoute('/admin/_authed/analytics/$code')({
  validateSearch: (search: Record<string, unknown>): { days?: number } => {
    const days = Number(search.days);
    return { days: (RANGE_OPTIONS as readonly number[]).includes(days) && days !== 30 ? days : undefined };
  },
  loaderDeps: ({ search }) => ({ days: search.days ?? 30 }),
  loader: async ({ params, deps }) => {
    const data = await fetchLinkAnalytics({ data: { code: params.code, days: deps.days } });
    if (!data) throw notFound();
    return data;
  },
  head: ({ params }) => ({ meta: [{ title: `/${params.code} analytics · go` }] }),
  notFoundComponent: () => (
    <div className="rounded-lg border border-border bg-surface p-8 text-center">
      <p className="font-medium">That short link does not exist.</p>
      <Link to="/admin" className="mt-2 inline-block text-sm text-accent hover:underline">
        Back to links
      </Link>
    </div>
  ),
  component: AnalyticsPage,
});

function Tile({ label, value, hint }: { label: string; value: number; hint?: string }) {
  return (
    <div className="rounded-lg border border-border bg-surface p-4">
      <div className="text-xs font-medium uppercase tracking-wide text-muted">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{formatNumber(value)}</div>
      {hint ? <div className="mt-0.5 text-xs text-muted">{hint}</div> : null}
    </div>
  );
}

function AnalyticsPage() {
  const data = Route.useLoaderData();
  const { admin } = Route.useRouteContext();
  const navigate = useNavigate({ from: Route.fullPath });
  const { link, totals, series, breakdowns, recent, rangeDays } = data;
  const shortUrl = `${admin.origin}/${link.short_code}`;
  const n = totals.trackedClicks;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-start gap-3">
        <div className="mr-auto min-w-0">
          <Link to="/admin" className="mb-1 inline-flex items-center gap-1 text-sm text-muted hover:text-fg">
            <ArrowLeft className="size-4" aria-hidden /> Links
          </Link>
          <h1 className="flex items-center gap-2 font-mono text-xl font-semibold">
            /{link.short_code}
            <button
              type="button"
              aria-label="Copy short URL"
              className="rounded p-1 text-muted hover:bg-bg hover:text-fg"
              onClick={async () => ((await copyText(shortUrl)) ? toast.success('Copied', shortUrl) : toast.error('Could not copy', shortUrl))}
            >
              <Copy className="size-4" aria-hidden />
            </button>
          </h1>
          <a
            href={link.destination_url}
            target="_blank"
            rel="noreferrer noopener"
            className="mt-0.5 inline-flex max-w-full items-center gap-1 truncate text-sm text-muted hover:text-accent"
          >
            <span className="truncate">{link.destination_url}</span>
            <ExternalLink className="size-3.5 shrink-0" aria-hidden />
          </a>
          {link.notes ? <p className="mt-1 text-sm text-muted">{link.notes}</p> : null}
        </div>
        <div className="flex items-center gap-1 rounded-lg border border-border bg-surface p-1" role="group" aria-label="Date range">
          {RANGE_OPTIONS.map((d) => (
            <Button
              key={d}
              size="sm"
              variant={d === rangeDays ? 'primary' : 'ghost'}
              aria-pressed={d === rangeDays}
              onClick={() => navigate({ search: { days: d === 30 ? undefined : d } })}
            >
              {d} days
            </Button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label="Total clicks" value={totals.clicks} hint={`${formatNumber(n)} tracked in the last ${rangeDays} days`} />
        <Tile label="Unique visitors" value={totals.uniqueVisitors} hint={`last ${rangeDays} days`} />
        <Tile label="Countries" value={totals.countries} hint={`last ${rangeDays} days`} />
        <Tile label="Last 24 hours" value={totals.last24h} />
      </div>

      <section className="rounded-lg border border-border bg-surface p-4">
        <h2 className="mb-2 text-sm font-semibold">Clicks per day <span className="font-normal text-muted">(UTC)</span></h2>
        <ClicksChart series={series} />
      </section>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Breakdown title="Country" items={breakdowns.country} total={n} />
        <Breakdown title="City" items={breakdowns.city} total={n} />
        <Breakdown title="Device" items={breakdowns.device} total={n} />
        <Breakdown title="Browser" items={breakdowns.browser} total={n} />
        <Breakdown title="Operating system" items={breakdowns.os} total={n} />
        <Breakdown title="Referrer" items={breakdowns.referrer} total={n} />
        <Breakdown title="UTM source" items={breakdowns.utmSource} total={n} />
        <Breakdown title="UTM campaign" items={breakdowns.utmCampaign} total={n} />
        <Breakdown title="Language" items={breakdowns.language} total={n} />
        <Breakdown title="Cloudflare data centre" items={breakdowns.colo} total={n} />
      </div>

      <section className="overflow-hidden rounded-lg border border-border bg-surface">
        <h2 className="border-b border-border px-4 py-3 text-sm font-semibold">Recent clicks</h2>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px] text-left text-sm">
            <thead className="border-b border-border bg-bg text-xs uppercase tracking-wide text-muted">
              <tr>
                <th className="px-4 py-2 font-medium">Time</th>
                <th className="px-4 py-2 font-medium">Location</th>
                <th className="px-4 py-2 font-medium">Device</th>
                <th className="px-4 py-2 font-medium">Browser</th>
                <th className="px-4 py-2 font-medium">OS</th>
                <th className="px-4 py-2 font-medium">Referrer</th>
                <th className="px-4 py-2 font-medium">UTM</th>
                <th className="px-4 py-2 font-medium">Lang</th>
                <th className="px-4 py-2 font-medium">Colo</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {recent.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-8 text-center text-muted">No clicks recorded yet.</td>
                </tr>
              ) : (
                recent.map((row) => {
                  const href = safeHref(row.referer);
                  const utm = [row.utm_source, row.utm_medium, row.utm_campaign].filter(Boolean).join(' / ');
                  return (
                    <tr key={row.id}>
                      <td className="whitespace-nowrap px-4 py-2 text-muted">{formatDateTime(row.timestamp, admin.timeZone)}</td>
                      <td className="px-4 py-2">{[row.city, row.region, row.country].filter(Boolean).join(', ') || '—'}</td>
                      <td className="px-4 py-2">{row.bot_category ? `bot (${row.bot_category})` : row.device_type || '—'}</td>
                      <td className="px-4 py-2">{[row.browser_name, row.browser_version].filter(Boolean).join(' ') || '—'}</td>
                      <td className="px-4 py-2">{[row.os_name, row.os_version].filter(Boolean).join(' ') || '—'}</td>
                      <td className="max-w-[14rem] truncate px-4 py-2">
                        {href ? (
                          <a href={href} target="_blank" rel="noreferrer noopener" className="text-accent hover:underline" title={href}>
                            {new URL(href).hostname}
                          </a>
                        ) : (
                          <span className="text-muted">{row.referer || 'Direct'}</span>
                        )}
                      </td>
                      <td className="max-w-[12rem] truncate px-4 py-2 text-muted" title={utm}>{utm || '—'}</td>
                      <td className="px-4 py-2 text-muted">{row.language || '—'}</td>
                      <td className="px-4 py-2 font-mono text-xs text-muted">{row.colo || '—'}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
      <p className="text-xs text-muted">
        Created {formatDateTime(link.created_at, admin.timeZone)} · last click {formatDateTime(link.last_clicked, admin.timeZone)}.
        Analytics are kept for 90 days; visitor IPs are stored only as salted hashes.
      </p>
    </div>
  );
}
