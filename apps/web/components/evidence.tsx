import { CheckCircle2, CircleHelp, Coins, Scale, TrendingUp, XCircle } from 'lucide-react';

/**
 * How evidence is labelled everywhere (map reality check, chat sources): one wording, one colour and one icon per
 * status, so a reader never has to rely on colour alone and the same status never reads differently on two pages.
 */
const claim: Record<string, { label: string; tone: string; Icon: typeof CheckCircle2 }> = {
  confirmed: { label: '可作事实', tone: 'badge-green', Icon: CheckCircle2 },
  contested: { label: '有争议', tone: 'badge-amber', Icon: Scale },
  unreliable: { label: '经不起检验', tone: 'badge-red', Icon: XCircle },
  unverified: { label: '证据不足', tone: 'badge-outline', Icon: CircleHelp },
};

export function ClaimStatusBadge({ status }: { status: string }) {
  const c = claim[status] ?? { label: status, tone: '', Icon: CircleHelp };
  return <span className={`badge ${c.tone}`}><c.Icon size={12} />{c.label}</span>;
}

/** The person or publisher behind a claim gains if it is believed. */
export function StakeBadge() {
  return <span className="badge badge-amber" title="说这话的人或机构会因为别人相信它而得利"><Coins size={12} />说话人有利益</span>;
}

/** An optimistic claim; when it failed the checks it cannot be used as a basis. */
export function OptimismBadge({ failed = false }: { failed?: boolean }) {
  return <span className={`badge${failed ? ' badge-outline' : ''}`} title={failed ? '乐观说法没有通过时间、利益或来源检验，只能当作「有人这么说」' : undefined}><TrendingUp size={12} />{failed ? '乐观说法，未通过检验' : '乐观说法'}</span>;
}
