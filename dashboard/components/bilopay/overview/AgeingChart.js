'use client';
import { ChartCard } from '../charts/shared';
import { RangeCaption, fmtCents } from './shared';

const TONE = {
  current: 'bg-forest', '1_30': 'bg-[#E8A820]', '31_60': 'bg-[#D98A2B]', '61_90': 'bg-[#D9553F]', '90_plus': 'bg-failed-fg',
};

// Unpaid invoice balances by how late they are, as of today.
export default function AgeingChart({ ageing, onOpenOverdue }) {
  const bands = ageing.bands;
  const max = Math.max(1, ...bands.map((b) => b.cents));
  const total = bands.reduce((s, b) => s + b.cents, 0);
  const overdue = bands.filter((b) => b.key !== 'current').reduce((s, b) => s + b.cents, 0);
  return (
    <ChartCard labelledBy="ageing-title" title="Overdue invoice ageing"
      subtitle={total ? `${fmtCents(overdue)} of ${fmtCents(total)} unpaid is overdue` : 'No unpaid invoices'}
      action={<RangeCaption>{ageing.asOf.label}</RangeCaption>}>
      <ul className="space-y-3">
        {bands.map((b) => (
          <li key={b.key}>
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="font-medium text-ink">{b.label}</span>
              <span className="tabular-nums"><span className="font-bold text-ink">{fmtCents(b.cents)}</span><span className="text-muted"> · {b.count}</span></span>
            </div>
            <div className="mt-1.5 h-2.5 rounded-full bg-tint overflow-hidden" aria-hidden="true">
              <div className={`h-full rounded-full ${TONE[b.key]}`} style={{ width: `${b.cents ? Math.max(2, (b.cents / max) * 100) : 0}%` }} />
            </div>
          </li>
        ))}
      </ul>
      {overdue > 0 && onOpenOverdue && (
        <button type="button" onClick={onOpenOverdue}
          className="mt-5 min-h-11 px-4 rounded-[14px] border-[1.5px] border-field text-sm font-bold text-ink hover:border-forest transition-colors">
          View overdue invoices
        </button>
      )}
    </ChartCard>
  );
}
