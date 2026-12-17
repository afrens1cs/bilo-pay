'use client';
import Rings from '../Rings';
import { fmtCents } from './shared';

function Card({ label, period, children, foot, tone = 'light' }) {
  const dark = tone === 'dark';
  return (
    <section aria-label={label}
      className={`@container relative overflow-hidden rounded-[24px] p-6 min-w-0 flex flex-col gap-3 ${dark ? 'bg-forest text-white' : 'bg-card border border-line'}`}>
      {dark && <Rings className="-top-24 -right-24 w-[240px] h-[240px]" />}
      <div className="relative flex flex-col gap-1">
        <p className={`text-xs font-bold uppercase tracking-[0.14em] ${dark ? 'text-white/80' : 'text-muted'}`}>{label}</p>
        <p className={`text-xs ${dark ? 'text-white/70' : 'text-muted'}`}>{period}</p>
      </div>
      <div className="relative">{children}</div>
      {foot && <p className={`relative mt-auto text-sm ${dark ? 'text-white/80' : 'text-muted'}`}>{foot}</p>}
    </section>
  );
}

const Big = ({ children, className = 'text-ink' }) => (
  <p className={`font-display font-extrabold leading-tight text-[clamp(20px,12.5cqi,32px)] tracking-tight break-words ${className}`}>{children}</p>
);
const NA = ({ children }) => <p className="text-sm font-bold text-ink">{children}</p>;

// The six headline numbers. Every card says which dates it covers.
export default function KpiCards({ cards }) {
  const { collected, expenses, surplus, outstanding, successRate, failed } = cards;
  const period = collected.range.label;
  return (
    <div className="grid gap-4 @min-[640px]:gap-6 grid-cols-1 @min-[500px]:grid-cols-2 @min-[860px]:grid-cols-3 @min-[1480px]:grid-cols-6">
      <Card tone="dark" label="Collected" period={period}
        foot={`${collected.count} payment${collected.count === 1 ? '' : 's'}${collected.refundCents ? ` · ${fmtCents(collected.refundCents)} refunded` : ''}`}>
        <Big className="text-lime">{fmtCents(collected.cents)}</Big>
      </Card>

      <Card label="Expenses" period={period}
        foot={expenses.available ? `${expenses.count} entr${expenses.count === 1 ? 'y' : 'ies'}` : 'Add them under Expenses'}>
        {expenses.available ? <Big>{fmtCents(expenses.cents)}</Big> : <NA>{expenses.reason}</NA>}
      </Card>

      <Card label="Net surplus" period={period} foot={surplus.available ? 'Collected minus expenses' : null}>
        {surplus.available
          ? <Big className={surplus.cents < 0 ? 'text-failed-fg' : 'text-ink'}>{fmtCents(surplus.cents)}</Big>
          : <NA>{surplus.reason}</NA>}
      </Card>

      <Card label="Outstanding invoices" period={outstanding.asOf.label}
        foot={outstanding.overdueCount
          ? <span className="text-failed-fg font-bold">{fmtCents(outstanding.overdueCents)} overdue ({outstanding.overdueCount})</span>
          : (outstanding.count ? 'None overdue' : null)}>
        <Big>{fmtCents(outstanding.cents)}</Big>
        <p className="text-sm text-muted">{outstanding.count} unpaid invoice{outstanding.count === 1 ? '' : 's'}</p>
      </Card>

      <Card label="Success rate" period={period}
        foot={successRate.available ? `${successRate.success} paid · ${successRate.failed} not completed` : null}>
        {successRate.available ? (
          <>
            <Big>{successRate.pct}%</Big>
            <div className="mt-2 h-2 rounded-full bg-sand overflow-hidden" role="img" aria-label={`${successRate.pct}% of payments completed`}>
              <div className="h-full bg-forest" style={{ width: `${Math.min(100, successRate.pct)}%` }} />
            </div>
          </>
        ) : <NA>{successRate.reason}</NA>}
      </Card>

      <Card label="Failed payments" period={period}
        foot={failed.archived ? `${failed.archived} archived, not counted` : (failed.count ? null : 'Retries that succeeded aren’t counted')}>
        <Big className={failed.count ? 'text-failed-fg' : 'text-ink'}>{failed.count}</Big>
        {failed.topReasons?.length > 0 && (
          <ul className="mt-2 space-y-1">
            {failed.topReasons.slice(0, 2).map((r) => (
              <li key={r.label} className="flex justify-between gap-2 text-xs text-muted"><span className="truncate" title={r.label}>{r.label}</span><span className="font-bold text-ink tabular-nums">{r.count}</span></li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
