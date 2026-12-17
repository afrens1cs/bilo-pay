'use client';
import { Cell, Pie, PieChart } from 'recharts';
import { CheckIcon, PendingIcon, XIcon } from '../Icons';
import { COLORS, ChartCard, OUTCOMES, useReducedMotion } from './shared';

const ICONS = { success: CheckIcon, pending: PendingIcon, failed: XIcon };
const pct = (n, total) => (total ? Math.round((n / total) * 100) : 0);

// Donut: outer radius 60 with a 22px ring → inner 49, outer 71.
export default function OutcomesDonut({ outcomes, count, subtitle }) {
  const reduced = useReducedMotion();
  const total = OUTCOMES.reduce((s, o) => s + (outcomes?.[o.key] || 0), 0);
  const data = OUTCOMES.map((o) => ({ ...o, value: outcomes?.[o.key] || 0 })).filter((d) => d.value > 0);
  const summary = total
    ? OUTCOMES.map((o) => `${outcomes[o.key]} ${o.label.toLowerCase()} (${pct(outcomes[o.key], total)}%)`).join(', ')
    : 'No payments yet';

  return (
    <ChartCard labelledBy="outcomes-title" title="Payment outcomes" subtitle={subtitle || `Based on the ${count} transactions shown`}>
      <div className="flex flex-wrap items-center gap-6">
        <div role="img" aria-label={`Payment outcomes: ${summary}.`} className="relative w-[160px] h-[160px] shrink-0 mx-auto sm:mx-0">
          <PieChart width={160} height={160} accessibilityLayer={false}>
            <Pie data={total ? data : [{ key: 'none', value: 1 }]} dataKey="value" nameKey="label" cx="50%" cy="50%"
              innerRadius={49} outerRadius={71} startAngle={90} endAngle={-270}
              stroke="#FFFFFF" strokeWidth={total && data.length > 1 ? 2 : 0} isAnimationActive={!reduced}>
              {(total ? data : [{ key: 'none' }]).map((d) => <Cell key={d.key} fill={d.color || COLORS.sand} />)}
            </Pie>
          </PieChart>
          <div aria-hidden="true" className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
            <span className="font-display font-extrabold text-[32px] leading-none text-ink">{total}</span>
            <span className="text-xs text-muted mt-1">payments</span>
          </div>
        </div>

        {total ? (
          <ul className="flex-1 min-w-[180px] space-y-3">
            {OUTCOMES.map((o) => {
              const Icon = ICONS[o.key];
              const n = outcomes[o.key];
              return (
                <li key={o.key} className="flex items-center gap-3">
                  <span aria-hidden="true" className="w-3.5 h-3.5 rounded-[4px] shrink-0" style={{ background: o.color }} />
                  <Icon className="w-4 h-4 text-muted shrink-0" />
                  <span className="flex-1 text-sm font-medium text-ink">{o.label}</span>
                  <span className="text-sm font-bold text-ink tabular-nums">{n}</span>
                  <span className="w-11 text-right text-sm text-muted tabular-nums">{pct(n, total)}%</span>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="flex-1 min-w-[180px] font-bold text-ink">Your first payments will appear here</p>
        )}
      </div>
    </ChartCard>
  );
}
