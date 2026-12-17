'use client';
import { useState } from 'react';
import { ChartCard } from '../charts/shared';
import { RangeCaption, Toggle, fmtCents } from './shared';

function Row({ label, block, emphasis = false }) {
  if (!block.available) {
    return (
      <div className="py-3 border-b border-rule last:border-b-0">
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-sm font-bold text-ink">{label}</span>
          <span className="text-sm font-bold text-muted">Not enough data</span>
        </div>
        <p className="mt-1 text-xs text-muted">{block.reason}</p>
      </div>
    );
  }
  const neg = (n) => (n < 0 ? 'text-failed-fg' : 'text-ink');
  return (
    <div className="py-3 border-b border-rule last:border-b-0">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-sm font-bold text-ink">{label}</span>
        <span className={`font-display font-extrabold tabular-nums ${emphasis ? 'text-2xl' : 'text-lg'} ${neg(block.expected)}`}>{fmtCents(block.expected)}</span>
      </div>
      <div className="mt-1 flex flex-wrap justify-between gap-x-4 text-xs text-muted tabular-nums">
        <span>Low <span className={`font-bold ${neg(block.low)}`}>{fmtCents(block.low)}</span></span>
        <span>High <span className={`font-bold ${neg(block.high)}`}>{fmtCents(block.high)}</span></span>
        {block.soFarCents != null && <span>So far <span className="font-bold text-ink">{fmtCents(block.soFarCents)}</span></span>}
      </div>
    </div>
  );
}

// Month-end and year-end projections with low / expected / high scenarios and
// the assumptions behind them. Withheld (with the reason) without enough data.
export default function ProjectionsCard({ projections }) {
  const [kind, setKind] = useState('month');
  const p = projections[kind];
  return (
    <ChartCard labelledBy="proj-title" title="Projections"
      subtitle="Expected outcome with low and high scenarios"
      action={<div className="flex flex-wrap items-center gap-2">
        <RangeCaption>{p.label}</RangeCaption>
        <Toggle label="Projection period" value={kind} onChange={setKind} options={[{ key: 'month', label: 'Month-end' }, { key: 'year', label: 'Year-end' }]} />
      </div>}>
      <div>
        <Row label="Income" block={p.income} />
        <Row label="Expenses" block={p.expenses} />
        <Row label="Surplus" block={p.surplus} emphasis />
      </div>
      <details className="mt-4 rounded-[14px] bg-tint border border-rule px-4 py-3 group">
        <summary className="cursor-pointer text-sm font-bold text-ink list-none flex items-center justify-between">
          How this is worked out
          <span aria-hidden="true" className="text-muted group-open:rotate-180 transition-transform">⌄</span>
        </summary>
        <ul className="mt-3 space-y-2 text-sm text-muted list-disc pl-5">
          <li>Income = collected so far + payments still expected from unpaid invoices, upcoming recurring invoices and upcoming term fees, + payment-link income at its usual rate.</li>
          <li>Expenses = spent so far + recurring expenses still due + other spending at its recent daily rate.</li>
          {p.assumptions.map((a) => <li key={a}>{a}</li>)}
          <li>Low = least income with most spending; high = the opposite.</li>
        </ul>
      </details>
    </ChartCard>
  );
}
