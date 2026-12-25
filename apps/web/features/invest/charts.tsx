'use client';
import { Table2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

/**
 * Investment charts on the same method as components/charts.tsx: thin 2px lines, recessive axes, crosshair or
 * per-mark hover, fixed series colors, a legend for 2+ series, and a table view as the text alternative.
 */

function useWidth(min = 240) {
  // A callback ref, so a chart whose container appears after loading still gets measured.
  const [el, ref] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(640);
  useEffect(() => {
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(min, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, [el, min]);
  return { ref, width };
}

const shortDate = (d: string) => (d.length >= 10 ? `${d.slice(2, 4)}/${d.slice(5, 7)}` : d);
const fmtDefault = (v: number) => (Math.abs(v) >= 1000 ? Math.round(v).toLocaleString('zh-CN') : Math.abs(v) >= 1 ? v.toFixed(2) : v.toFixed(3));

export interface Series { name: string; color: string; points: { date: string; value: number | null }[]; dashed?: boolean; width?: number }

function ChartFrame({ label, caption, table, children }: { label: string; caption?: React.ReactNode; table?: { head: string[]; rows: (string | number)[][] }; children: React.ReactNode }) {
  const [showTable, setShowTable] = useState(false);
  return (
    <figure className="ichart">
      <div className="ichart-head">
        <figcaption className="small strong">{label}</figcaption>
        {table && <button className="btn btn-ghost btn-xs" onClick={() => setShowTable(!showTable)} aria-pressed={showTable}><Table2 size={13} />{showTable ? '图表' : '表格'}</button>}
      </div>
      {showTable && table ? (
        <div className="ichart-table"><table className="itable"><thead><tr>{table.head.map((h) => <th key={h}>{h}</th>)}</tr></thead><tbody>{table.rows.slice(-400).map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody></table></div>
      ) : children}
      {caption && <div className="ichart-caption tiny faint">{caption}</div>}
    </figure>
  );
}

/** Multi-series date chart with optional band, reference lines and a crosshair tooltip. */
export function SeriesChart({ series, label, caption, height = 220, format = fmtDefault, refs = [], band, yDomain, percent }: {
  series: Series[]; label: string; caption?: React.ReactNode; height?: number; format?: (v: number) => string;
  refs?: { value: number; label?: string }[]; band?: { upper: (number | null)[]; lower: (number | null)[]; color: string; name: string }; yDomain?: [number, number]; percent?: boolean;
}) {
  const { ref, width } = useWidth();
  const svg = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const dates = series[0]?.points.map((p) => p.date) ?? [];
  const n = dates.length;
  const pad = { l: 52, r: 12, t: 10, b: 22 };
  const vals = [...series.flatMap((s) => s.points.map((p) => p.value)), ...(band ? [...band.upper, ...band.lower] : []), ...refs.map((r) => r.value)].filter((v): v is number => v !== null && Number.isFinite(v));
  const [lo, hi] = yDomain ?? [Math.min(...vals), Math.max(...vals)];
  const span = hi - lo || Math.abs(hi) * 0.1 || 1;
  const min = yDomain ? lo : lo - span * 0.06, max = yDomain ? hi : hi + span * 0.06;
  const x = (i: number) => pad.l + ((width - pad.l - pad.r) * i) / Math.max(1, n - 1);
  const y = (v: number) => pad.t + (height - pad.t - pad.b) * (1 - (v - min) / (max - min || 1));
  const path = (pts: (number | null)[]) => { let d = '', pen = false; pts.forEach((v, i) => { if (v === null || !Number.isFinite(v)) { pen = false; return; } d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`; pen = true; }); return d; };
  const bandPath = useMemo(() => {
    if (!band) return '';
    const idx = band.upper.map((v, i) => (v !== null && band.lower[i] !== null ? i : -1)).filter((i) => i >= 0);
    if (!idx.length) return '';
    return `M${idx.map((i) => `${x(i)},${y(band.upper[i]!)}`).join('L')}L${[...idx].reverse().map((i) => `${x(i)},${y(band.lower[i]!)}`).join('L')}Z`;
  }, [band, width, min, max]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!n || !vals.length) return <div className="chart-empty" ref={ref}>暂无数据</div>;
  const ticks = [min, min + (max - min) / 2, max];
  const every = Math.ceil(n / 6);
  const fmtY = percent ? (v: number) => `${(v * 100).toFixed(Math.abs(v) < 0.1 ? 1 : 0)}%` : format;
  const onMove = (e: React.MouseEvent) => {
    const rect = svg.current!.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * width;
    setHover(Math.max(0, Math.min(n - 1, Math.round(((px - pad.l) / (width - pad.l - pad.r)) * (n - 1)))));
  };
  const table = { head: ['日期', ...series.map((s) => s.name)], rows: dates.map((d, i) => [d, ...series.map((s) => (s.points[i]?.value === null || s.points[i]?.value === undefined ? '—' : fmtY(s.points[i].value!)))]) };
  return (
    <ChartFrame label={label} caption={caption} table={table}>
      {series.length > 1 && <div className="ilegend">{series.map((s) => <span key={s.name}><i style={{ background: s.color }} />{s.name}</span>)}{band && <span><i style={{ background: band.color, opacity: 0.3 }} />{band.name}</span>}</div>}
      <div className="chart" ref={ref} role="img" aria-label={`${label}：${series.map((s) => { const last = [...s.points].reverse().find((p) => p.value !== null); return last ? `${s.name} 最新 ${fmtY(last.value!)}（${last.date}）` : s.name; }).join('，')}`}>
        <svg ref={svg} width={width} height={height} viewBox={`0 0 ${width} ${height}`} onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
          {ticks.map((t, k) => <g key={k}><line x1={pad.l} x2={width - pad.r} y1={y(t)} y2={y(t)} className="grid" /><text x={pad.l - 6} y={y(t) + 3} className="axis" textAnchor="end">{fmtY(t)}</text></g>)}
          {band && <path d={bandPath} fill={band.color} opacity={0.12} />}
          {(() => {
            // Skip labels that would collide with the previous one; the line stays and the table view lists every level.
            let lastY = -Infinity;
            return [...refs].sort((a, b) => y(a.value) - y(b.value)).map((r, k) => {
              const ry = y(r.value);
              const show = r.label && ry - lastY > 13;
              if (show) lastY = ry;
              return <g key={k}><line x1={pad.l} x2={width - pad.r} y1={ry} y2={ry} className="target" />{show && <text x={width - pad.r} y={ry - 3} className="axis" textAnchor="end">{r.label}</text>}</g>;
            });
          })()}
          {series.map((s) => <path key={s.name} d={path(s.points.map((p) => p.value))} fill="none" stroke={s.color} strokeWidth={s.width ?? 2} strokeDasharray={s.dashed ? '4 3' : undefined} strokeLinejoin="round" strokeLinecap="round" />)}
          {dates.map((d, i) => i % every === 0 && <text key={i} x={x(i)} y={height - 6} className="axis" textAnchor="middle">{shortDate(d)}</text>)}
          {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={height - pad.b} className="crosshair" />}
          {hover !== null && series.map((s) => s.points[hover]?.value !== null && s.points[hover]?.value !== undefined && <circle key={s.name} cx={x(hover)} cy={y(s.points[hover].value!)} r={4} fill={s.color} stroke="var(--surface)" strokeWidth={2} />)}
        </svg>
        {hover !== null && (
          <div className="chart-tip" style={{ left: `${Math.min(Math.max((x(hover) / width) * 100, 14), 86)}%`, top: 4 }}>
            <span>{dates[hover]}</span>
            {series.map((s) => <b key={s.name} style={{ fontWeight: 500 }}>{series.length > 1 ? `${s.name} ` : ''}{s.points[hover]?.value === null || s.points[hover]?.value === undefined ? '—' : fmtY(s.points[hover].value!)}</b>)}
          </div>
        )}
      </div>
    </ChartFrame>
  );
}

/** Signed bars on a date axis (MACD histogram, daily changes). */
export function SignedBars({ points, label, caption, height = 110, format = fmtDefault }: { points: { date: string; value: number | null }[]; label: string; caption?: React.ReactNode; height?: number; format?: (v: number) => string }) {
  const { ref, width } = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const vals = points.map((p) => p.value).filter((v): v is number => v !== null && Number.isFinite(v));
  if (!vals.length) return <div className="chart-empty" ref={ref}>暂无数据</div>;
  const m = Math.max(...vals.map(Math.abs)) || 1;
  const pad = { l: 52, r: 12, t: 6, b: 8 };
  const band = (width - pad.l - pad.r) / points.length;
  const y = (v: number) => pad.t + ((height - pad.t - pad.b) / 2) * (1 - v / m);
  return (
    <ChartFrame label={label} caption={caption} table={{ head: ['日期', label], rows: points.map((p) => [p.date, p.value === null ? '—' : format(p.value)]) }}>
      <div className="chart" ref={ref} role="img" aria-label={`${label}，最新 ${format(vals[vals.length - 1])}`}>
        <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} onMouseLeave={() => setHover(null)}>
          <line x1={pad.l} x2={width - pad.r} y1={y(0)} y2={y(0)} className="grid" />
          <text x={pad.l - 6} y={y(m) + 8} className="axis" textAnchor="end">{format(m)}</text><text x={pad.l - 6} y={y(-m)} className="axis" textAnchor="end">{format(-m)}</text>
          {points.map((p, i) => p.value !== null && Number.isFinite(p.value) && (
            <rect key={i} x={pad.l + band * i} width={Math.max(1, band - (band > 3 ? 1 : 0))} y={Math.min(y(0), y(p.value))} height={Math.max(0.5, Math.abs(y(p.value) - y(0)))} fill={p.value >= 0 ? 'var(--series-3)' : 'var(--series-8)'} opacity={hover === null || hover === i ? 0.9 : 0.4} onMouseEnter={() => setHover(i)} />
          ))}
        </svg>
        {hover !== null && points[hover].value !== null && <div className="chart-tip" style={{ left: `${Math.min(Math.max(((pad.l + band * hover) / width) * 100, 14), 86)}%`, top: 2 }}><b>{format(points[hover].value!)}</b><span>{points[hover].date}</span></div>}
      </div>
    </ChartFrame>
  );
}

/** Histogram of returns with an optional marker (e.g. the VaR cut). */
export function Histogram({ bins, label, caption, marker, height = 150 }: { bins: { from: number; to: number; count: number }[]; label: string; caption?: React.ReactNode; marker?: { value: number; label: string }; height?: number }) {
  const { ref, width } = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  if (!bins.length) return <div className="chart-empty" ref={ref}>暂无数据</div>;
  const pad = { l: 34, r: 10, t: 10, b: 22 };
  const maxC = Math.max(...bins.map((b) => b.count)) || 1;
  const lo = bins[0].from, hi = bins[bins.length - 1].to;
  const x = (v: number) => pad.l + ((width - pad.l - pad.r) * (v - lo)) / (hi - lo || 1);
  const y = (c: number) => pad.t + (height - pad.t - pad.b) * (1 - c / maxC);
  const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
  return (
    <ChartFrame label={label} caption={caption} table={{ head: ['区间', '天数'], rows: bins.map((b) => [`${pct(b.from)} ~ ${pct(b.to)}`, b.count]) }}>
      <div className="chart" ref={ref} role="img" aria-label={`${label}，共 ${bins.reduce((s, b) => s + b.count, 0)} 天`}>
        <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} onMouseLeave={() => setHover(null)}>
          <line x1={pad.l} x2={width - pad.r} y1={y(0)} y2={y(0)} className="grid" />
          {bins.map((b, i) => <rect key={i} x={x(b.from) + 1} width={Math.max(1, x(b.to) - x(b.from) - 2)} y={y(b.count)} height={y(0) - y(b.count)} rx={2} fill={b.to <= 0 ? 'var(--series-8)' : 'var(--series-1)'} opacity={hover === null || hover === i ? 0.85 : 0.4} onMouseEnter={() => setHover(i)} />)}
          {[lo, 0, hi].filter((v) => v >= lo && v <= hi).map((v) => <text key={v} x={x(v)} y={height - 6} className="axis" textAnchor="middle">{pct(v)}</text>)}
          {marker && marker.value >= lo && <g><line x1={x(marker.value)} x2={x(marker.value)} y1={pad.t} y2={y(0)} className="target" /><text x={x(marker.value) + 4} y={pad.t + 10} className="axis">{marker.label}</text></g>}
        </svg>
        {hover !== null && <div className="chart-tip" style={{ left: `${Math.min(Math.max((x(bins[hover].from) / width) * 100, 14), 86)}%`, top: 4 }}><b>{bins[hover].count} 天</b><span>{pct(bins[hover].from)} ~ {pct(bins[hover].to)}</span></div>}
      </div>
    </ChartFrame>
  );
}

/** Options payoff: P&L at expiry and today against the underlying price, with breakevens and spot. */
export function PayoffChart({ expiry, today, spot, breakevens, label, caption, height = 240 }: { expiry: { S: number; pnl: number }[]; today?: { S: number; pnl: number }[]; spot: number; breakevens: number[]; label: string; caption?: React.ReactNode; height?: number }) {
  const { ref, width } = useWidth();
  const svg = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const pts = expiry.filter((p) => p.S >= spot * 0.6 && p.S <= spot * 1.4);
  if (!pts.length) return <div className="chart-empty" ref={ref}>暂无数据</div>;
  const tpts = (today ?? []).filter((p) => p.S >= spot * 0.6 && p.S <= spot * 1.4);
  const all = [...pts.map((p) => p.pnl), ...tpts.map((p) => p.pnl), 0];
  const lo = Math.min(...all), hi = Math.max(...all), span = hi - lo || 1;
  const pad = { l: 60, r: 12, t: 12, b: 24 };
  const xs = [pts[0].S, pts[pts.length - 1].S];
  const x = (s: number) => pad.l + ((width - pad.l - pad.r) * (s - xs[0])) / (xs[1] - xs[0] || 1);
  const y = (v: number) => pad.t + (height - pad.t - pad.b) * (1 - (v - (lo - span * 0.08)) / (span * 1.16));
  const line = (p: { S: number; pnl: number }[]) => p.map((q, i) => `${i ? 'L' : 'M'}${x(q.S).toFixed(1)},${y(q.pnl).toFixed(1)}`).join('');
  const money = (v: number) => `${v < 0 ? '-' : ''}$${Math.abs(Math.round(v)).toLocaleString('en-US')}`;
  const onMove = (e: React.MouseEvent) => {
    const rect = svg.current!.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * width;
    const s = xs[0] + ((px - pad.l) / (width - pad.l - pad.r)) * (xs[1] - xs[0]);
    let best = 0;
    pts.forEach((p, i) => { if (Math.abs(p.S - s) < Math.abs(pts[best].S - s)) best = i; });
    setHover(best);
  };
  const near = (arr: { S: number; pnl: number }[], s: number) => arr.reduce((a, p) => (Math.abs(p.S - s) < Math.abs(a.S - s) ? p : a), arr[0]);
  return (
    <ChartFrame label={label} caption={caption} table={{ head: ['标的价格', '评估时点盈亏', ...(tpts.length ? ['今天盈亏'] : [])], rows: pts.filter((_, i) => i % 3 === 0).map((p) => [p.S.toFixed(2), money(p.pnl), ...(tpts.length ? [money(near(tpts, p.S).pnl)] : [])]) }}>
      <div className="ilegend"><span><i style={{ background: 'var(--series-1)' }} />评估时点盈亏</span>{tpts.length > 0 && <span><i style={{ background: 'var(--series-2)' }} />今天（模型价）</span>}</div>
      <div className="chart" ref={ref} role="img" aria-label={`${label}：盈亏平衡点 ${breakevens.map((b) => b.toFixed(2)).join('、') || '无'}，现价 ${spot.toFixed(2)}`}>
        <svg ref={svg} width={width} height={height} viewBox={`0 0 ${width} ${height}`} onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
          <line x1={pad.l} x2={width - pad.r} y1={y(0)} y2={y(0)} stroke="var(--text-3)" strokeWidth={1} />
          {[lo, hi].map((v, k) => <text key={k} x={pad.l - 6} y={y(v) + 3} className="axis" textAnchor="end">{money(v)}</text>)}
          <text x={pad.l - 6} y={y(0) + 3} className="axis" textAnchor="end">$0</text>
          <path d={`${line(pts)}L${x(pts[pts.length - 1].S)},${y(0)}L${x(pts[0].S)},${y(0)}Z`} fill="var(--series-1)" opacity={0.08} />
          <path d={line(pts)} fill="none" stroke="var(--series-1)" strokeWidth={2} strokeLinejoin="round" />
          {tpts.length > 0 && <path d={line(tpts)} fill="none" stroke="var(--series-2)" strokeWidth={2} strokeDasharray="5 3" />}
          <line x1={x(spot)} x2={x(spot)} y1={pad.t} y2={height - pad.b} className="crosshair" /><text x={x(spot)} y={height - 8} className="axis" textAnchor="middle">现价 {spot.toFixed(2)}</text>
          {breakevens.filter((b) => b >= xs[0] && b <= xs[1]).map((b) => <g key={b}><circle cx={x(b)} cy={y(0)} r={4} fill="var(--surface)" stroke="var(--text-2)" strokeWidth={2} /><text x={x(b)} y={y(0) - 8} className="axis" textAnchor="middle">{b.toFixed(2)}</text></g>)}
          {hover !== null && <><line x1={x(pts[hover].S)} x2={x(pts[hover].S)} y1={pad.t} y2={height - pad.b} className="crosshair" /><circle cx={x(pts[hover].S)} cy={y(pts[hover].pnl)} r={4} fill="var(--series-1)" stroke="var(--surface)" strokeWidth={2} /></>}
        </svg>
        {hover !== null && <div className="chart-tip" style={{ left: `${Math.min(Math.max((x(pts[hover].S) / width) * 100, 14), 86)}%`, top: 4 }}><span>标的 {pts[hover].S.toFixed(2)}</span><b>评估时点 {money(pts[hover].pnl)}</b>{tpts.length > 0 && <b style={{ fontWeight: 500 }}>今天 {money(near(tpts, pts[hover].S).pnl)}</b>}</div>}
      </div>
    </ChartFrame>
  );
}

/** Diverging heatmap (correlations, sensitivity grids). Cells carry their value as text; color is never the only cue. */
export function Heatmap({ rows, cols, values, label, caption, format = (v: number) => v.toFixed(2), center = 0, range, highlight }: { rows: string[]; cols: string[]; values: (number | null)[][]; label: string; caption?: React.ReactNode; format?: (v: number) => string; center?: number; range?: number; highlight?: [number, number] }) {
  const flat = values.flat().filter((v): v is number => v !== null && Number.isFinite(v));
  const r = range ?? (Math.max(...flat.map((v) => Math.abs(v - center))) || 1);
  const bg = (v: number | null) => {
    if (v === null || !Number.isFinite(v)) return 'var(--bg-muted)';
    const t = Math.max(-1, Math.min(1, (v - center) / r));
    return `color-mix(in oklab, ${t >= 0 ? 'var(--div-pos)' : 'var(--div-neg)'} ${Math.round(Math.abs(t) * 70)}%, var(--surface))`;
  };
  return (
    <figure className="ichart">
      <div className="ichart-head"><figcaption className="small strong">{label}</figcaption></div>
      <div className="heatmap-wrap">
        <table className="heatmap" aria-label={label}>
          <thead><tr><th />{cols.map((c) => <th key={c} scope="col">{c}</th>)}</tr></thead>
          <tbody>{rows.map((rw, i) => <tr key={rw}><th scope="row">{rw}</th>{cols.map((c, j) => <td key={c} style={{ background: bg(values[i][j]) }} className={highlight && highlight[0] === i && highlight[1] === j ? 'hl' : ''}>{values[i][j] === null || !Number.isFinite(values[i][j]!) ? '—' : format(values[i][j]!)}</td>)}</tr>)}</tbody>
        </table>
      </div>
      {caption && <div className="ichart-caption tiny faint">{caption}</div>}
    </figure>
  );
}

/** Horizontal bars for allocations, contributions and rankings; negative values extend left. */
export function HBars({ items, label, caption, format = (v: number) => `${(v * 100).toFixed(1)}%`, color = 'var(--series-1)' }: { items: { label: string; value: number; hint?: string }[]; label: string; caption?: React.ReactNode; format?: (v: number) => string; color?: string }) {
  const m = Math.max(...items.map((i) => Math.abs(i.value)), 1e-9);
  const hasNeg = items.some((i) => i.value < 0);
  return (
    <figure className="ichart">
      <div className="ichart-head"><figcaption className="small strong">{label}</figcaption></div>
      <div className="hbars" role="list" aria-label={label}>
        {items.map((i) => (
          <div key={i.label} className="hbar" role="listitem" title={i.hint}>
            <span className="hbar-label">{i.label}</span>
            <span className={`hbar-track${hasNeg ? ' signed' : ''}`}>
              <span className="hbar-fill" style={{ width: `${(Math.abs(i.value) / m) * (hasNeg ? 50 : 100)}%`, background: i.value < 0 ? 'var(--series-8)' : color, ...(hasNeg ? (i.value < 0 ? { right: '50%' } : { left: '50%' }) : {}) }} />
            </span>
            <span className="hbar-value">{format(i.value)}</span>
          </div>
        ))}
      </div>
      {caption && <div className="ichart-caption tiny faint">{caption}</div>}
    </figure>
  );
}
