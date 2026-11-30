'use client';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AXIS_TICK, COLORS, ChartCard, EmptyChart, OUTCOMES, TooltipBox, fmtLongDay, fmtWeekday, useReducedMotion } from './shared';

function PerDayTooltip({ active, payload }) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  return <TooltipBox title={fmtLongDay(p.day)} rows={OUTCOMES.map((o) => [o.label, p[o.key]])} />;
}

// Stacked bars: success at the bottom, pending in the middle, failed on top.
export default function PaymentsPerDayChart({ perDay }) {
  const reduced = useReducedMotion();
  const days = perDay || [];
  const totals = Object.fromEntries(OUTCOMES.map((o) => [o.key, days.reduce((s, d) => s + d[o.key], 0)]));
  const any = OUTCOMES.some((o) => totals[o.key] > 0);

  return (
    <ChartCard labelledBy="perday-title" title="Payments per day" subtitle="Split by outcome · last 7 days">
      {!any ? <EmptyChart /> : (
        <>
          <div aria-hidden="true" className="h-[200px] -mx-2">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={days} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} accessibilityLayer={false}>
                <CartesianGrid vertical={false} stroke={COLORS.grid} />
                <XAxis dataKey="day" tickFormatter={fmtWeekday} tick={AXIS_TICK} tickLine={false} axisLine={false} />
                <YAxis allowDecimals={false} tick={AXIS_TICK} tickLine={false} axisLine={false} width={28} />
                <Tooltip content={<PerDayTooltip />} cursor={{ fill: COLORS.forest, fillOpacity: 0.06 }} />
                {OUTCOMES.map((o) => (
                  <Bar key={o.key} dataKey={o.key} name={o.label} stackId="day" fill={o.color}
                    stroke="#FFFFFF" strokeWidth={2} maxBarSize={44} isAnimationActive={!reduced} />
                ))}
              </BarChart>
            </ResponsiveContainer>
          </div>
          <ul className="mt-4 flex flex-wrap gap-x-5 gap-y-2" aria-label="Totals over the last 7 days">
            {OUTCOMES.map((o) => (
              <li key={o.key} className="flex items-center gap-2 text-sm">
                <span aria-hidden="true" className="w-3 h-3 rounded-[3px]" style={{ background: o.color }} />
                <span className="text-ink font-medium">{o.label}</span>
                <span className="text-muted tabular-nums">{totals[o.key]}</span>
              </li>
            ))}
          </ul>
          <table className="sr-only">
            <caption>Payments per day by outcome, last 7 days</caption>
            <thead><tr><th scope="col">Day</th>{OUTCOMES.map((o) => <th key={o.key} scope="col">{o.label}</th>)}</tr></thead>
            <tbody>{days.map((d) => <tr key={d.day}><td>{fmtLongDay(d.day)}</td>{OUTCOMES.map((o) => <td key={o.key}>{d[o.key]}</td>)}</tr>)}</tbody>
          </table>
        </>
      )}
    </ChartCard>
  );
}
