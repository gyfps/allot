// Small dependency-free line chart for the backtest.

interface Series { name: string; color: string; points: { t: number; value: number }[]; dash?: boolean }

export function LineChart({ series, height = 220, money }: { series: Series[]; height?: number; money: (v: number) => string }) {
  const W = 720, H = height, L = 8, R = 64, T = 12, B = 26;
  const all = series.flatMap((s) => s.points);
  if (all.length < 2) return <div className="muted small">Not enough history yet.</div>;
  const t0 = Math.min(...all.map((p) => p.t)), t1 = Math.max(...all.map((p) => p.t));
  let v0 = Math.min(...all.map((p) => p.value)), v1 = Math.max(...all.map((p) => p.value));
  const pad = (v1 - v0) * 0.08 || 1; v0 -= pad; v1 += pad;
  const x = (t: number) => L + ((t - t0) / (t1 - t0 || 1)) * (W - L - R);
  const y = (v: number) => T + (1 - (v - v0) / (v1 - v0)) * (H - T - B);
  const ticks = [v0 + pad, (v0 + v1) / 2, v1 - pad];
  const months: number[] = [];
  const d = new Date(t0 * 1000); d.setUTCDate(1); d.setUTCHours(0, 0, 0, 0);
  for (let m = 0; m < 30; m++) {
    const dt = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + m, 1) / 1000;
    if (dt > t1) break;
    if (dt >= t0) months.push(dt);
  }
  const every = Math.ceil(months.length / 6);
  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={series.map((s) => s.name).join(' vs ')}>
      {ticks.map((v, i) => (
        <g key={i}>
          <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="var(--line-2)" />
          <text x={W - R + 8} y={y(v) + 4} fontSize="12" fill="var(--ink-3)">{money(v)}</text>
        </g>
      ))}
      {months.filter((_, i) => i % every === 0).map((m) => (
        <text key={m} x={x(m)} y={H - 6} fontSize="12" fill="var(--ink-3)" textAnchor="middle">
          {new Date(m * 1000).toLocaleDateString('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' })}
        </text>
      ))}
      {series.map((s) => (
        <path key={s.name} fill="none" stroke={s.color} strokeWidth={s.dash ? 1.5 : 2.25} strokeDasharray={s.dash ? '5 4' : undefined}
          d={s.points.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.value).toFixed(1)}`).join('')} />
      ))}
      {series.map((s) => {
        const p = s.points.at(-1)!;
        return <circle key={s.name + 'e'} cx={x(p.t)} cy={y(p.value)} r="3.5" fill={s.color} />;
      })}
    </svg>
  );
}
