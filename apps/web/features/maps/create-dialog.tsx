'use client';
import { FileUp, PenLine, Sparkles } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ModelChip } from '@/components/model-picker';
import { Dialog } from '@/components/ui/dialog';
import { Field, Segmented, Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api, invalidate, useApi } from '@/lib/api';
import type { MapDetail, MapKind, ModelRef } from '@/lib/types';
import { mapKinds } from './map-card';
import { InvestCreate } from '../invest/create';

const examples: Record<MapKind, string[]> = {
  life: ['三年内从后端工程师转型为 AI 应用工程师', '今年把身体练好：减重 8kg，能跑半马', '30 岁前存够 50 万并建立被动收入', '平衡工作与家庭，每周有高质量陪伴时间'],
  knowledge: ['35 岁有房贷，家里该怎么配置重疾险和医疗险', '本科计算机，英国、新加坡、香港读硕士怎么选', '从后端开发转行做 AI 产品经理', '长期失眠，怎么系统地改善', '系统学习机器学习，目标能读懂论文并复现', '了解新能源汽车行业，有哪些工作机会'],
  mind: ['我的副业可以做什么', '一本书《思考，快与慢》的读书笔记', '团队季度规划的头脑风暴', '搬家需要考虑的所有事'],
  invest: [],
};

const detailFields: Record<MapKind, { key: string; label: string; placeholder: string }[]> = {
  life: [
    { key: '现状', label: '现在的状态', placeholder: '年龄、职业、技能、资源等（可空）' },
    { key: '时间跨度', label: '时间跨度', placeholder: '例如 1 年 / 3 年 / 5 年' },
    { key: '约束', label: '限制条件', placeholder: '每周可投入时间、预算、家庭等' },
  ],
  knowledge: [
    { key: '我的情况', label: '你的情况（可选）', placeholder: '年龄、城市、预算、基础…' },
    { key: '期望', label: '最想得到什么', placeholder: '一个结论、一份计划、一套知识…' },
    { key: '限制', label: '限制条件（可选）', placeholder: '时间、预算、家庭…' },
  ],
  mind: [],
  invest: [],
};

export function CreateMapDialog({ open, onClose, initialKind = 'knowledge' }: { open: boolean; onClose: () => void; initialKind?: MapKind }) {
  const router = useRouter();
  const ui = useUi();
  const [kind, setKind] = useState<MapKind>(initialKind);
  const [mode, setMode] = useState<'ai' | 'blank' | 'import'>('ai');
  const [prompt, setPrompt] = useState('');
  const [details, setDetails] = useState<Record<string, string>>({});
  const [markdown, setMarkdown] = useState('');
  const [model, setModel] = useState<ModelRef | null>(null);
  const [busy, setBusy] = useState(false);
  const [intent, setIntent] = useState<'auto' | 'learn' | 'decide' | 'plan' | 'solve'>('auto');
  const [web, setWeb] = useState(true);
  const [reality, setReality] = useState(true);
  const [depth, setDepth] = useState<'standard' | 'deep' | 'deepest'>('deep');
  const [domain, setDomain] = useState('auto');
  const { data: packs } = useApi<{ items: { id: string; label: string; description: string; sections: string[] }[] }>(open ? '/maps/packs' : null);
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => { if (open) { setKind(initialKind); setPrompt(''); setDetails({}); setMarkdown(''); setMode('ai'); } }, [open, initialKind]);
  useEffect(() => {
    if (!busy) { setElapsed(0); return; }
    const t = setInterval(() => setElapsed((e) => e + 1), 1000);
    return () => clearInterval(t);
  }, [busy]);

  const submit = async () => {
    setBusy(true);
    try {
      let result: MapDetail;
      if (mode === 'ai') result = await api('/maps/generate', { body: { kind, prompt, details, model, ...(kind === 'knowledge' ? { intent, web, depth, domain, reality: web && reality } : {}), ...(kind === 'life' ? { reality } : {}) } });
      else if (mode === 'import') result = await api('/maps/import', { body: { kind, markdown } });
      else result = await api('/maps', { body: { kind, title: prompt || '未命名地图' } });
      await invalidate('/maps', '/dashboard');
      onClose();
      router.push(`/maps/${result.map.id}`);
    } catch (e) { ui.error(e); } finally { setBusy(false); }
  };

  const valid = mode === 'import' ? markdown.trim().length > 0 : mode === 'ai' ? prompt.trim().length >= 2 : true;
  return (
    <Dialog open={open} onClose={() => !busy && onClose()} size="wide" title="新建地图" description="说出你想了解、想决定、想完成或想解决的事，AI 会画出全景、给出方案和可执行的步骤。"
      footer={kind === 'invest' ? undefined : <>
        {mode === 'ai' && <ModelChip value={model} onChange={setModel} feature="maps" />}
        <div className="grow" />
        <button className="btn" onClick={onClose} disabled={busy}>取消</button>
        <button className="btn btn-primary" onClick={submit} disabled={!valid || busy}>
          {busy ? <><Spinner />{mode === 'ai' ? `生成中 ${elapsed}s` : '创建中'}</> : mode === 'ai' ? <><Sparkles />生成地图</> : mode === 'import' ? '导入' : '创建'}
        </button>
      </>}>
      <div className="kind-picker">
        {(Object.keys(mapKinds) as MapKind[]).map((k) => {
          const { icon: Icon, label, description, tone } = mapKinds[k];
          return (
            <button key={k} className="kind-option" aria-pressed={kind === k} onClick={() => setKind(k)}>
              <span className={`kind-icon tone-${tone}`} style={{ width: 34, height: 34 }}><Icon size={18} /></span>
              <span className="strong">{label}</span>
              <span className="tiny muted">{description}</span>
            </button>
          );
        })}
      </div>
      {kind === 'invest' && <InvestCreate onClose={onClose} />}
      {kind !== 'invest' && <Segmented value={mode} onChange={setMode} options={[{ value: 'ai', label: 'AI 生成', icon: <Sparkles /> }, { value: 'blank', label: '空白', icon: <PenLine /> }, { value: 'import', label: '导入 Markdown', icon: <FileUp /> }]} />}
      {kind !== 'invest' && mode === 'ai' && (
        <>
          {kind === 'knowledge' && (
            <div className="intent-picker">
              {([['auto', '自动判断', '让 AI 识别'], ['learn', '学习领域', '系统了解'], ['decide', '做选择', '方案对比'], ['plan', '达成目标', '行动计划'], ['solve', '解决问题', '原因与方案']] as const).map(([v, l, d]) => (
                <button key={v} className="intent-opt" aria-pressed={intent === v} onClick={() => { setIntent(v); setWeb(v !== 'learn'); }}><span className="small strong">{l}</span><span className="tiny muted">{d}</span></button>
              ))}
            </div>
          )}
          <Field label={kind === 'knowledge' ? '你想探索什么？' : kind === 'life' ? '想实现什么？' : '中心主题'}>
            <textarea className="textarea" rows={3} autoFocus value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder={examples[kind][0]} disabled={busy} />
          </Field>
          <div className="row wrap gap-6">{examples[kind].map((ex) => <button key={ex} className="chip" onClick={() => setPrompt(ex)} disabled={busy}>{ex}</button>)}</div>
          {detailFields[kind].length > 0 && (
            <div className="detail-grid">
              {detailFields[kind].map((f) => (
                <Field key={f.key} label={f.label}><input className="input" placeholder={f.placeholder} value={details[f.key] ?? ''} onChange={(e) => setDetails({ ...details, [f.key]: e.target.value })} disabled={busy} /></Field>
              ))}
            </div>
          )}
          {kind === 'knowledge' && (
            <div className="row wrap gap-10">
              <Field label="领域">
                <select className="input input-sm" style={{ width: 180 }} value={domain} onChange={(e) => setDomain(e.target.value)} disabled={busy}>
                  <option value="auto">自动判断</option>
                  {packs?.items.map((p) => <option key={p.id} value={p.id} title={p.description}>{p.label}</option>)}
                </select>
              </Field>
              <Field label="探索深度" help={depth === 'standard' ? '全景 + 每个分支一层' : depth === 'deep' ? '再逐层深入最关键的 6 个要点（推荐）' : '逐层深入 14 个要点，最多 5 层，耗时更长'}>
                <Segmented value={depth} onChange={setDepth} options={[{ value: 'standard', label: '标准' }, { value: 'deep', label: '深入' }, { value: 'deepest', label: '透彻' }]} />
              </Field>
            </div>
          )}
          {kind === 'knowledge' && (
            <label className="row gap-8 small" style={{ cursor: 'pointer' }}>
              <input type="checkbox" checked={web} onChange={(e) => setWeb(e.target.checked)} />
              联网获取最新信息<span className="tiny faint">政策、价格、条款会变化时建议开启；需要 Claude CLI 或 Anthropic 模型，会多花一些时间</span>
            </label>
          )}
          {(kind === 'life' || (kind === 'knowledge' && web)) && (
            <label className="row gap-8 small" style={{ cursor: 'pointer' }}>
              <input type="checkbox" checked={reality} onChange={(e) => setReality(e.target.checked)} />
              参考真实用户反馈<span className="tiny faint">先查知乎、小红书、脉脉、一亩三分地、Reddit、Blind 上亲历者的帖子和招聘数据，检验常见说法再给建议；问题的关键词会发给搜索引擎，多花 2-4 分钟</span>
            </label>
          )}
          {busy && <p className="tiny faint pulse">AI 正在构建完整的地图结构（通常 20-90 秒，取决于模型）。完成后会自动打开。</p>}
        </>
      )}
      {kind !== 'invest' && mode === 'blank' && <Field label="标题"><input className="input" autoFocus value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="地图名称" onKeyDown={(e) => e.key === 'Enter' && submit()} /></Field>}
      {kind !== 'invest' && mode === 'import' && (
        <Field label="Markdown 大纲" help="支持标题（#）和缩进列表（- ），可直接粘贴 Obsidian、Logseq、XMind 导出的大纲或 markmap 文件，也可以选择 .md / .txt 文件（包括从 SunOS 导出的地图）。">
          <textarea className="textarea mono" rows={10} value={markdown} onChange={(e) => setMarkdown(e.target.value)} placeholder={'# 机器学习\n- 数学基础\n  - 线性代数\n  - 概率论\n- 监督学习\n  - 线性回归'} />
          <div className="row gap-6" style={{ marginTop: 6 }}>
            <label className="btn btn-sm"><FileUp />选择文件
              <input type="file" accept=".md,.markdown,.txt,text/markdown,text/plain" hidden aria-label="选择 Markdown 文件" onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (!file) return;
                // The import request carries the text; the server accepts up to 2 MB.
                if (file.size > 2 * 1024 * 1024) { ui.error(new Error(`「${file.name}」有 ${(file.size / 1024 / 1024).toFixed(1)} MB，导入的大纲最多 2 MB`)); return; }
                setMarkdown(await file.text());
              }} />
            </label>
            {markdown && <span className="tiny faint">{markdown.split('\n').filter((l) => l.trim()).length} 行</span>}
          </div>
        </Field>
      )}
    </Dialog>
  );
}
