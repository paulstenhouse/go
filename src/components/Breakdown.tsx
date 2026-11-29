import { formatNumber } from '../lib/format';
import type { BreakdownItem } from '../worker/analytics';

interface Props {
  title: string;
  items: BreakdownItem[];
  total: number;
}

/** A ranked list with proportional bars (top N for one dimension). */
export function Breakdown({ title, items, total }: Props) {
  return (
    <section className="rounded-lg border border-border bg-surface p-4">
      <h3 className="mb-3 text-sm font-semibold">{title}</h3>
      {items.length === 0 ? (
        <p className="text-sm text-muted">No data yet.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {items.map((item) => {
            const pct = total > 0 ? (item.count / total) * 100 : 0;
            return (
              <li key={item.label} className="text-sm">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="truncate" title={item.label}>
                    {item.label}
                  </span>
                  <span className="shrink-0 tabular-nums text-muted">
                    {formatNumber(item.count)} <span className="text-xs">({pct.toFixed(0)}%)</span>
                  </span>
                </div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-bg">
                  <svg className="block h-full w-full text-accent" viewBox="0 0 100 1" preserveAspectRatio="none" aria-hidden>
                    <rect width={pct} height={1} fill="currentColor" />
                  </svg>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
