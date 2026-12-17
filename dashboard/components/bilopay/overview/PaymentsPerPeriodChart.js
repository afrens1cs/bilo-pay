'use client';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AXIS_TICK, COLORS, ChartCard, EmptyChart, OUTCOMES, TooltipBox, useReducedMotion } from '../charts/shared';
import { RangeCaption } from './shared';

const TITLE = { day: 'Payments per day', week: 'Payments per week', month: 'Payments per month' };

function Tip({ active, payload }) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  return <TooltipBox title={p.label} rows={OUTCOMES.map((o) => [o.label, p[o.key]])} />;
}

// Stacked bars by outcome. A payment and its retries count once.
export default function PaymentsPerPeriodChart({ series, range }) {
  const reduced = useReducedMotion();
  const any = series.some((b) => b.success || b.pending || b.failed);
  return (
    <ChartCard labelledBy="ppp-title" title={TITLE[range.bucket]} subtitle="Split by outcome · a payment and its retries count once"
      action={<RangeCaption>{range.label}</RangeCaption>}>
      {!any ? <EmptyChart message="No payments in this period" /> : (
        <div aria-hidden="true" className="h-[220px] -mx-2">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={series} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} accessibilityLayer={false}>
              <CartesianGrid vertical={false} stroke={COLORS.grid} />
              <XAxis dataKey="short" tick={AXIS_TICK} tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={12} />
              <YAxis allowDecimals={false} tick={AXIS_TICK} tickLine={false} axisLine={false} width={28} />
              <Tooltip content={<Tip />} cursor={{ fill: COLORS.forest, fillOpacity: 0.06 }} />
              {OUTCOMES.map((o) => (
                <Bar key={o.key} dataKey={o.key} name={o.label} stackId="p" fill={o.color} isAnimationActive={!reduced} />
              ))}
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </ChartCard>
  );
}
