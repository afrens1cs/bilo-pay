'use client';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AXIS_TICK, COLORS, ChartCard, EmptyChart, TooltipBox, useReducedMotion } from '../charts/shared';
import { RangeCaption, compactCents, fmtCents } from './shared';

const EXPENSE = '#E8A820';
const BUCKET = { day: 'per day', week: 'per week', month: 'per month' };

function Tip({ active, payload, hasExpenses }) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  const rows = [['Collected', fmtCents(p.collectedCents)]];
  if (hasExpenses) rows.push(['Expenses', fmtCents(p.expensesCents)], ['Surplus', fmtCents(p.collectedCents - p.expensesCents)]);
  return <TooltipBox title={p.start === p.end ? p.label : `${p.label}`} rows={rows} />;
}

export default function CollectionsExpensesChart({ series, range, hasExpenses }) {
  const reduced = useReducedMotion();
  const any = series.some((b) => b.collectedCents || b.expensesCents);
  const totalIn = series.reduce((s, b) => s + b.collectedCents, 0);
  const totalOut = series.reduce((s, b) => s + b.expensesCents, 0);
  return (
    <ChartCard labelledBy="cve-title" title="Collections vs expenses"
      subtitle={hasExpenses ? `${fmtCents(totalIn)} collected · ${fmtCents(totalOut)} spent` : `${fmtCents(totalIn)} collected · add expenses to compare`}
      action={<RangeCaption>{range.label} · {BUCKET[range.bucket]}</RangeCaption>}>
      {!any ? <EmptyChart message="Nothing collected or spent in this period" /> : (
        <>
          <div aria-hidden="true" className="h-[260px] -mx-2">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={series} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barGap={2} accessibilityLayer={false}>
                <CartesianGrid vertical={false} stroke={COLORS.grid} />
                <XAxis dataKey="short" tick={AXIS_TICK} tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={12} />
                <YAxis tickFormatter={compactCents} tick={AXIS_TICK} tickLine={false} axisLine={false} width={44} />
                <Tooltip content={<Tip hasExpenses={hasExpenses} />} cursor={{ fill: COLORS.forest, fillOpacity: 0.06 }} />
                <Legend verticalAlign="top" height={28} iconType="circle" wrapperStyle={{ fontSize: 13 }} />
                <Bar dataKey="collectedCents" name="Collected" fill={COLORS.forest} radius={[4, 4, 0, 0]} isAnimationActive={!reduced} />
                {hasExpenses && <Bar dataKey="expensesCents" name="Expenses" fill={EXPENSE} radius={[4, 4, 0, 0]} isAnimationActive={!reduced} />}
              </BarChart>
            </ResponsiveContainer>
          </div>
          <p className="sr-only">
            {range.label}: {fmtCents(totalIn)} collected{hasExpenses ? `, ${fmtCents(totalOut)} in expenses` : ''}.
          </p>
        </>
      )}
    </ChartCard>
  );
}
