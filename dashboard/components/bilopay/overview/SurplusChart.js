'use client';
import { useState } from 'react';
import { Area, CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AXIS_TICK, COLORS, ChartCard, TooltipBox, useReducedMotion } from '../charts/shared';
import { RangeCaption, Toggle, Unavailable, compactCents, fmtCents } from './shared';

function Tip({ active, payload }) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  const rows = [];
  if (p.actual != null) rows.push(['Actual', fmtCents(p.actual)]);
  if (p.expected != null && p.actual == null) rows.push(['Expected', fmtCents(p.expected)], ['Range', `${fmtCents(p.low)} to ${fmtCents(p.high)}`]);
  return <TooltipBox title={p.label} rows={rows} />;
}

// Cumulative surplus (collected − expenses) since the start of the month or
// year: solid = actual, dashed = expected, band = low–high projection.
export default function SurplusChart({ surplus, today }) {
  const [kind, setKind] = useState('month');
  const reduced = useReducedMotion();
  const s = surplus[kind];
  const data = s.points.map((p) => ({ ...p, band: p.low != null ? [p.low, p.high] : null }));
  const hasActual = data.some((p) => p.actual != null);
  const noExpenses = /No expenses/.test(s.reason || '');
  return (
    <ChartCard labelledBy="surplus-title" title="Cumulative surplus"
      subtitle={s.projected ? 'Actual to today, then projected (expected, with low–high range)' : 'Actual to today'}
      action={<div className="flex flex-wrap items-center gap-2">
        <RangeCaption>{s.label}</RangeCaption>
        <Toggle label="Period" value={kind} onChange={setKind} options={[{ key: 'month', label: 'Month' }, { key: 'year', label: 'Year' }]} />
      </div>}>
      {noExpenses ? <Unavailable title="Add expenses to see your surplus" reason="Surplus is what you collect minus what you spend. Record expenses (or import a CSV) under Expenses." /> : (
        <>
          {!hasActual ? <Unavailable reason="No activity yet in this period" /> : (
            <div aria-hidden="true" className="h-[240px] -mx-2">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }} accessibilityLayer={false}>
                  <CartesianGrid vertical={false} stroke={COLORS.grid} />
                  <XAxis dataKey="label" tick={AXIS_TICK} tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={14} />
                  <YAxis tickFormatter={compactCents} tick={AXIS_TICK} tickLine={false} axisLine={false} width={48} />
                  <ReferenceLine y={0} stroke={COLORS.muted} strokeDasharray="2 4" />
                  <ReferenceLine x={data.find((p) => p.date === today)?.label} stroke={COLORS.sand} label={{ value: 'Today', position: 'insideTopLeft', fill: COLORS.muted, fontSize: 11 }} />
                  <Tooltip content={<Tip />} />
                  {s.projected && <Area dataKey="band" stroke="none" fill={COLORS.lime} fillOpacity={0.45} isAnimationActive={!reduced} connectNulls />}
                  {s.projected && <Line dataKey="expected" stroke={COLORS.forest} strokeWidth={2} strokeDasharray="6 5" dot={false} isAnimationActive={!reduced} connectNulls />}
                  <Line dataKey="actual" stroke={COLORS.forest} strokeWidth={3} dot={false} isAnimationActive={!reduced} connectNulls />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          )}
          {!s.projected && s.reason && (
            <p className="mt-3 rounded-[14px] bg-tint border border-rule px-4 py-3 text-sm text-muted"><span className="font-bold text-ink">No projection yet.</span> {s.reason}.</p>
          )}
          <p className="sr-only">
            {(() => {
              const last = [...data].reverse().find((p) => p.actual != null);
              const end = data.at(-1);
              return `${s.label}. Surplus so far ${fmtCents(last?.actual ?? 0)}.${s.projected ? ` Expected at ${end.label}: ${fmtCents(end.expected)} (from ${fmtCents(end.low)} to ${fmtCents(end.high)}).` : ''}`;
            })()}
          </p>
        </>
      )}
    </ChartCard>
  );
}
