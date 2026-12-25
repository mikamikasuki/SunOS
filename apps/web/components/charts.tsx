'use client';
import { useEffect, useMemo, useRef, useState } from 'react';

/**
 * Small SVG charts following the dataviz method: thin marks, 4px rounded data ends,
 * 2px lines, recessive axes, a hover layer on every plot, colors from --series-*.
 */

export interface Point { label: string; value: number | null; hint?: string }

/** Draw at the container's real pixel width so text and strokes never stretch. */
function useWidth() {
  // A callback ref, so a chart whose container appears after loading still gets measured.
  const [el, ref] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(560);
  useEffect(() => {
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(200, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return { ref, width };
}

function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  if (p === 0) return v;
  const n = v / p;
  const rounded = (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
  return Number.isFinite(rounded) ? rounded : v;
}

/** Positioned in percent of the chart width, since the SVG scales to its container. */
function Tooltip({ x, y, width, children }: { x: number; y: number; width: number; children: React.ReactNode }) {
  const pct = Math.min(Math.max((x / width) * 100, 12), 88);
  return <div className="chart-tip" style={{ left: `${pct}%`, top: y }}>{children}</div>;
}

export function BarChart({ data, color = 'var(--series-1)', target, unit = '', height = 150, format = (v: number) => v.toLocaleString('zh-CN'), label }: {
  data: Point[]; color?: string; target?: number | null; unit?: string; height?: number; format?: (v: number) => string; label: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const { ref, width } = useWidth();
  const pad = { l: 34, r: 8, t: 10, b: 20 };
  const validTarget = target != null && Number.isFinite(target) && target > 0 ? target : null;
  const observedMax = Math.max(validTarget ?? 0, ...data.map((d) => d.value !== null && Number.isFinite(d.value) ? d.value : 0));
  const max = niceMax(observedMax <= Number.MAX_VALUE / 1.05 ? observedMax * 1.05 : observedMax);
  const band = (width - pad.l - pad.r) / Math.max(1, data.length);
  const barW = Math.min(24, Math.max(3, band - 2));
  const y = (v: number) => pad.t + (height - pad.t - pad.b) * (1 - v / max);
  const every = Math.ceil(data.length / 7);
  const ticks = [0, max / 2, max];
  return (
    <div className="chart" role="img" aria-label={label} ref={ref}>
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} onMouseLeave={() => setHover(null)}>
        {ticks.map((t) => <g key={t}><line x1={pad.l} x2={width - pad.r} y1={y(t)} y2={y(t)} className="grid" /><text x={pad.l - 6} y={y(t) + 3} className="axis" textAnchor="end">{t >= 1000 ? `${Math.round(t / 1000)}k` : Math.round(t * 10) / 10}</text></g>)}
        {data.map((d, i) => {
          const cx = pad.l + band * i + band / 2;
          const v = d.value !== null && Number.isFinite(d.value) ? d.value : 0;
          const h = Math.max(0, y(0) - y(v));
          const r = Math.min(4, h / 2, barW / 2);
          const x0 = cx - barW / 2, top = y(v);
          return (
            <g key={i} onMouseEnter={() => setHover(i)}>
              <rect x={pad.l + band * i} y={pad.t} width={band} height={height - pad.t - pad.b} fill="transparent" />
              {d.value !== null && h > 0 && (
                <path d={`M${x0},${y(0)} V${top + r} Q${x0},${top} ${x0 + r},${top} H${x0 + barW - r} Q${x0 + barW},${top} ${x0 + barW},${top + r} V${y(0)} Z`} fill={color} opacity={hover === null || hover === i ? 1 : 0.45} />
              )}
              {i % every === 0 && <text x={cx} y={height - 5} className="axis" textAnchor="middle">{d.label}</text>}
            </g>
          );
        })}
        {validTarget !== null ? <><line x1={pad.l} x2={width - pad.r} y1={y(validTarget)} y2={y(validTarget)} className="target" /><text x={width - pad.r} y={y(validTarget) - 4} className="axis" textAnchor="end">目标 {format(validTarget)}</text></> : null}
      </svg>
      {hover !== null && (
        <Tooltip x={pad.l + band * hover + band / 2} y={4} width={width}>
          <b>{data[hover].value === null || !Number.isFinite(data[hover].value) ? '无数据' : `${format(data[hover].value!)}${unit}`}</b><span>{data[hover].hint ?? data[hover].label}</span>
        </Tooltip>
      )}
    </div>
  );
}

export function LineChart({ data, color = 'var(--series-1)', target, unit = '', height = 150, label, format = (v: number) => String(Math.abs(v) > Number.MAX_VALUE / 10 ? v : Math.round(v * 10) / 10) }: {
  data: Point[]; color?: string; target?: number | null; unit?: string; height?: number; label: string; format?: (v: number) => string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const box = useRef<SVGSVGElement>(null);
  const { ref, width } = useWidth();
  const pad = { l: 34, r: 10, t: 12, b: 20 };
  const vals = data.map((d) => d.value).filter((v): v is number => v !== null && Number.isFinite(v));
  const validTarget = target != null && Number.isFinite(target) ? target : null;
  // Scale before subtracting, including for values near opposite numeric limits.
  const scale = Math.max(...vals.map(Math.abs), Math.abs(validTarget ?? 0)) || 1;
  const lo = vals.length ? Math.min(...vals.map((v) => v / scale), validTarget === null ? Infinity : validTarget / scale) : 0;
  const hi = vals.length ? Math.max(...vals.map((v) => v / scale), validTarget === null ? -Infinity : validTarget / scale) : 1;
  const span = hi - lo || Math.abs(hi) * 0.1 || 1;
  const min = lo - span * 0.15, max = hi + span * 0.15;
  const x = (i: number) => pad.l + ((width - pad.l - pad.r) * i) / Math.max(1, data.length - 1);
  const y = (v: number) => pad.t + (height - pad.t - pad.b) * (1 - (v / scale - min) / (max - min));
  const path = useMemo(() => {
    let d = '';
    let pen = false;
    data.forEach((p, i) => { if (p.value === null || !Number.isFinite(p.value)) { pen = false; return; } d += `${pen ? 'L' : 'M'}${x(i)},${y(p.value)} `; pen = true; });
    return d;
  }, [data, min, max, scale, width]); // eslint-disable-line react-hooks/exhaustive-deps
  const every = Math.ceil(data.length / 6);
  const onMove = (e: React.MouseEvent) => {
    const rect = box.current!.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * width;
    const i = Math.round(((px - pad.l) / (width - pad.l - pad.r)) * (data.length - 1));
    setHover(Math.max(0, Math.min(data.length - 1, i)));
  };
  if (!vals.length) return <div className="chart-empty" ref={ref}>暂无数据</div>;
  const last = [...data.keys()].reverse().find((i) => data[i].value !== null && Number.isFinite(data[i].value))!;
  const tickValue = (v: number) => Math.max(-Number.MAX_VALUE, Math.min(Number.MAX_VALUE, v * scale));
  return (
    <div className="chart" role="img" aria-label={label} ref={ref}>
      <svg ref={box} width={width} height={height} viewBox={`0 0 ${width} ${height}`} onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
        {[min, (min + max) / 2, max].map((t, k) => { const v = tickValue(t); return <g key={k}><line x1={pad.l} x2={width - pad.r} y1={y(v)} y2={y(v)} className="grid" /><text x={pad.l - 6} y={y(v) + 3} className="axis" textAnchor="end">{format(v)}</text></g>; })}
        {validTarget !== null ? <line x1={pad.l} x2={width - pad.r} y1={y(validTarget)} y2={y(validTarget)} className="target" /> : null}
        <path d={path} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {data.map((p, i) => i % every === 0 && <text key={i} x={x(i)} y={height - 5} className="axis" textAnchor="middle">{p.label}</text>)}
        {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={height - pad.b} className="crosshair" />}
        {[hover !== null && data[hover].value !== null && Number.isFinite(data[hover].value) ? hover : null, last].filter((i): i is number => i !== null).map((i) => (
          <circle key={i} cx={x(i)} cy={y(data[i].value!)} r={4} fill={color} stroke="var(--surface)" strokeWidth={2} />
        ))}
      </svg>
      {hover !== null && (
        <Tooltip x={x(hover)} y={4} width={width}>
          <b>{data[hover].value === null || !Number.isFinite(data[hover].value) ? '无数据' : `${format(data[hover].value!)}${unit}`}</b><span>{data[hover].hint ?? data[hover].label}</span>
        </Tooltip>
      )}
    </div>
  );
}

export interface RingSpec { key: string; label: string; value: number | null; max: number | null; color: string; display: string }

/** Concentric progress rings (Apple Fitness style), direct-labeled in the legend beside them. */
export function Rings({ rings, size = 132 }: { rings: RingSpec[]; size?: number }) {
  const [hover, setHover] = useState<string | null>(null);
  const stroke = 11;
  const gap = 3;
  return (
    <div className="rings">
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={rings.map((r) => `${r.label} ${r.display}`).join('，')}>
        {rings.map((r, i) => {
          const radius = size / 2 - stroke / 2 - i * (stroke + gap);
          const c = 2 * Math.PI * radius;
          const pct = Math.min(1, r.max !== null && r.max > 0 && r.value !== null ? r.value / r.max : 0);
          return (
            <g key={r.key} transform={`rotate(-90 ${size / 2} ${size / 2})`} onMouseEnter={() => setHover(r.key)} onMouseLeave={() => setHover(null)} opacity={hover && hover !== r.key ? 0.4 : 1}>
              <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke={r.color} strokeOpacity={0.16} strokeWidth={stroke} />
              {pct > 0 && <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke={r.color} strokeWidth={stroke} strokeLinecap="round" strokeDasharray={`${pct * c} ${c}`} />}
            </g>
          );
        })}
      </svg>
      <div className="ring-legend">
        {rings.map((r) => (
          <div key={r.key} className="ring-row" data-active={hover === r.key} onMouseEnter={() => setHover(r.key)} onMouseLeave={() => setHover(null)}>
            <span className="ring-swatch" style={{ background: r.color }} />
            <span className="small">{r.label}</span>
            <span className="small strong grow" style={{ textAlign: 'right' }}>{r.display}</span>
            <span className="tiny faint" style={{ width: 38, textAlign: 'right' }}>{r.value === null || r.max === null || r.max <= 0 || !Number.isFinite((r.value / r.max) * 100) ? '—' : `${Math.round((r.value / r.max) * 100)}%`}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Macro progress: one row per nutrient against its target. */
export function MacroBars({ items }: { items: { label: string; value: number | null; target: number | null; color: string; unit: string; incomplete?: boolean; unknown?: boolean }[] }) {
  return (
    <div className="col gap-8">
      {items.map((m) => {
        const pct = !m.incomplete && m.value !== null && m.target ? Math.min(100, (m.value / m.target) * 100) : 0;
        return (
          <div key={m.label} className="macro">
            <div className="row between small"><span className="row gap-6"><span className="ring-swatch" style={{ background: m.color }} />{m.label}</span><span><b>{m.value === null || m.unknown ? '未知' : `${m.incomplete ? '已知 ' : ''}${m.value}`}</b><span className="faint"> / {m.target ?? '目标未知'}{m.unit}</span></span></div>
            <div className="macro-track"><span style={{ width: `${pct}%`, background: m.color }} /></div>
          </div>
        );
      })}
    </div>
  );
}
