'use client';
import { useEffect, useState } from 'react';
import { Field, Switch } from '@/components/ui/misc';
import { useInvestSettings, useSaveSettings } from './common';

const providers = [
  { key: 'tiingo', label: 'Tiingo', help: '股票与 ETF 复权日线（免费：50 次/小时、1000 次/天、每月 500 个代码，仅限个人使用）', url: 'https://www.tiingo.com/account/api/token' },
  { key: 'massive', label: 'Massive（原 Polygon）', help: '日线备选（免费：5 次/分钟、2 年历史）', url: 'https://massive.com/dashboard/keys' },
  { key: 'alphavantage', label: 'Alpha Vantage', help: '近 100 个交易日行情、财报日历（免费：每天 25 次）', url: 'https://www.alphavantage.co/support/#api-key' },
  { key: 'marketdata', label: 'Marketdata.app', help: '期权链与希腊值（免费：每天 100 次，延迟 24 小时）', url: 'https://www.marketdata.app/dashboard/' },
  { key: 'fred', label: 'FRED', help: '美联储经济数据。条款禁止缓存，每次分析实时读取', url: 'https://fredaccount.stlouisfed.org/apikeys' },
];

export function InvestSettingsSection() {
  const { data } = useInvestSettings();
  const save = useSaveSettings();
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [ua, setUa] = useState('');
  useEffect(() => { if (data) { setKeys(Object.fromEntries(Object.entries(data.settings.keys).map(([k, v]) => [k, v ?? '']))); setUa(data.settings.secUserAgent ?? ''); } }, [data]);
  if (!data) return null;
  const s = data.settings;
  return (
    <section className="settings-section">
      <h2>投资数据</h2>
      <p>投资分析只读取行情和公开数据，不会下单，也不需要券商账户。下面的密钥只用于读取数据，保存在本机数据库里，不会写入日志；不要填写带交易权限的密钥。</p>
      <div className="card card-pad col gap-16">
        <Field label="SEC 联系信息" help="SEC 要求自动访问 EDGAR 时声明「名称 邮箱」，例如「Zhang San zhangsan@example.com」。只发送给 sec.gov，用于获取财报和公告。">
          <input className="input" style={{ maxWidth: 420 }} value={ua} onChange={(e) => setUa(e.target.value)} placeholder="名称 邮箱" />
        </Field>
        {providers.map((p) => (
          <Field key={p.key} label={<span className="row gap-6">{p.label}<a href={p.url} target="_blank" rel="noreferrer" className="tiny faint">申请密钥</a></span>} help={p.help}>
            <input className="input" style={{ maxWidth: 420 }} value={keys[p.key] ?? ''} onChange={(e) => setKeys({ ...keys, [p.key]: e.target.value })} placeholder="未配置" autoComplete="off" />
          </Field>
        ))}
        <p className="tiny faint" style={{ margin: 0 }}>不需要密钥的数据源：SEC EDGAR（需联系信息）、美国财政部收益率曲线、BLS、Frankfurter 与欧洲央行汇率、Coinbase 与 Kraken 加密行情。没有股票行情密钥时，也可以在分析台导入价格 CSV。</p>
        <div className="row end"><button className="btn btn-primary" onClick={() => save({ keys, secUserAgent: ua.trim() || null })}>保存</button></div>
      </div>
      <div className="card card-pad col gap-12" style={{ marginTop: 14 }}>
        <div className="strong">发送给 AI 的组合数据</div>
        <Switch checked={s.privacy.weightsOnly} onChange={(v) => save({ privacy: { ...s.privacy, weightsOnly: v } })} label="只发送权重和比例，不发送金额" />
        <Switch checked={s.privacy.hideTickers} onChange={(v) => save({ privacy: { ...s.privacy, hideTickers: v } })} label="把持仓代码换成代号（持仓A、持仓B…）" />
        <p className="tiny faint" style={{ margin: 0 }}>{data.notice.privacy}</p>
        <button className="btn btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => save({ noticeSeen: false })}>重新显示投资分析的范围说明</button>
        <p className="tiny faint" style={{ margin: 0 }}>{data.notice.fred}</p>
      </div>
    </section>
  );
}
