import { formatNumber } from '../lib/format';

interface Props {
  series: { day: string; count: number }[];
}

const W = 720;
const H = 200;
const PAD = { top: 12, right: 8, bottom: 24, left: 36 };

function niceMax(n: number): number {
  if (n <= 4) return 4;
  const step = 10 ** Math.floor(Math.log10(n));
  return Math.ceil(n / step) * step;
}

const dayLabel = (day: string) =>
  new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));

/**
 * Clicks per day as plain SVG bars. Colours come from the theme tokens via
 * currentColor / CSS variables, so it follows the design system's theme.
 */
export function ClicksChart({ series }: Props) {
  const max = niceMax(Math.max(0, ...series.map((s) => s.count)));
  const innerW = W - PAD.left - PAD.right;
  const innerH = H - PAD.top - PAD.bottom;
  const slot = innerW / Math.max(1, series.length);
  const barW = Math.max(2, Math.min(28, slot * 0.7));
  const ticks = [0, max / 2, max];
  const labelEvery = Math.ceil(series.length / 7);
  const total = series.reduce((sum, s) => sum + s.count, 0);

  return (
    <figure className="m-0">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full text-accent"
        role="img"
        aria-label={`Clicks per day: ${formatNumber(total)} over ${series.length} days`}
      >
        {ticks.map((t) => {
          const y = PAD.top + innerH - (t / max) * innerH;
          return (
            <g key={t}>
              <line x1={PAD.left} x2={W - PAD.right} y1={y} y2={y} stroke="var(--color-border)" strokeWidth={1} />
              <text x={PAD.left - 6} y={y} dy="0.32em" textAnchor="end" fontSize={11} fill="var(--color-muted)">
                {formatNumber(t)}
              </text>
            </g>
          );
        })}
        {series.map((s, i) => {
          const h = (s.count / max) * innerH;
          const x = PAD.left + i * slot + (slot - barW) / 2;
          return (
            <g key={s.day}>
              <rect x={x} y={PAD.top + innerH - h} width={barW} height={Math.max(0, h)} rx={2} fill="currentColor">
                <title>{`${dayLabel(s.day)}: ${formatNumber(s.count)} click${s.count === 1 ? '' : 's'}`}</title>
              </rect>
              {i % labelEvery === 0 ? (
                <text x={x + barW / 2} y={H - 6} textAnchor="middle" fontSize={11} fill="var(--color-muted)">
                  {dayLabel(s.day)}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
      <figcaption className="sr-only">Daily clicks, UTC days.</figcaption>
    </figure>
  );
}
