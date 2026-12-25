'use client';
import { Circle, Table2 } from 'lucide-react';
import { useState } from 'react';
import { LineChart } from '@/components/charts';
import type { ChatBlock } from '@/lib/types';

const fmt = (v: number) => v.toLocaleString('zh-CN', { maximumFractionDigits: 2 });

/** Categories side by side: one hue, bars sorted as given, the value printed at the end of each bar. */
function Bars({ block }: { block: ChatBlock }) {
  const items = block.items ?? [];
  const max = Math.max(...items.map((i) => Math.abs(i.value ?? 0)), 0) || 1;
  return (
    <ul className="cb-bars" aria-label={block.title || '分类比较'}>
      {items.map((i, n) => (
        <li key={n} title={i.note}>
          <span className="cb-bar-label truncate">{i.label}</span>
          <span className="cb-bar-track"><span className="cb-bar" style={{ width: `${Math.max(2, (Math.abs(i.value ?? 0) / max) * 100)}%` }} /></span>
          <span className="cb-bar-value">{fmt(i.value ?? 0)}{i.unit ?? block.unit ?? ''}</span>
        </li>
      ))}
    </ul>
  );
}

/** A table view of any numeric block, for reading exact values and for screen readers. */
function DataTable({ block }: { block: ChatBlock }) {
  const columns = block.type === 'table' ? block.columns ?? [] : ['项目', `数值${block.unit ? `（${block.unit}）` : ''}`];
  const rows = block.type === 'table' ? block.rows ?? [] : (block.items ?? []).map((i) => [i.label, `${fmt(i.value ?? 0)}${i.unit && !block.unit ? i.unit : ''}${i.note ? `（${i.note}）` : ''}`]);
  return (
    <div className="cb-table-wrap">
      <table className="cb-table">
        <thead><tr>{columns.map((c, i) => <th key={i}>{c}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{columns.map((_, j) => <td key={j}>{r[j] ?? ''}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

function BlockView({ block }: { block: ChatBlock }) {
  const [asTable, setAsTable] = useState(false);
  const chart = block.type === 'bars' || block.type === 'line';
  let body: React.ReactNode;
  if (block.type === 'metrics') {
    body = (
      <div className="cb-metrics">
        {(block.items ?? []).map((i, n) => (
          <div key={n} className="cb-metric">
            <div className="tiny faint">{i.label}</div>
            <div className="cb-metric-value">{fmt(i.value ?? 0)}<span className="small faint">{i.unit ?? block.unit ?? ''}</span></div>
            {i.note && <div className="tiny faint">{i.note}</div>}
          </div>
        ))}
      </div>
    );
  } else if (block.type === 'checklist') {
    body = <ul className="cb-checklist">{(block.items ?? []).map((i, n) => <li key={n}><Circle size={12} />{i.label}</li>)}</ul>;
  } else if (block.type === 'table' || asTable) {
    body = <DataTable block={block} />;
  } else if (block.type === 'bars') {
    body = <Bars block={block} />;
  } else {
    body = <LineChart data={(block.items ?? []).map((i) => ({ label: i.label, value: i.value ?? null, hint: i.note ?? i.label }))} unit={block.unit ?? ''} label={block.title || '变化趋势'} height={140} />;
  }
  return (
    <figure className="chat-block">
      {(block.title || chart) && (
        <figcaption className="row between gap-6">
          <span className="small strong">{block.title}</span>
          {chart && <button className="btn btn-ghost btn-sm" onClick={() => setAsTable((v) => !v)} aria-pressed={asTable}><Table2 size={13} />{asTable ? '看图' : '看表格'}</button>}
        </figcaption>
      )}
      {body}
    </figure>
  );
}

/** Content blocks attached to an assistant reply; every number in them was checked against what the assistant was given. */
export function ChatBlocks({ blocks }: { blocks: ChatBlock[] }) {
  return <div className="chat-blocks">{blocks.map((b, i) => <BlockView key={i} block={b} />)}</div>;
}
