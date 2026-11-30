'use client';
import { useState } from 'react';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AXIS_TICK, COLORS, ChartCard, EmptyChart, TooltipBox, compact, fmtDay, fmtLongDay, useReducedMotion } from './shared';
import { kes } from '../format';

const RANGES = [7, 30, 90];

function CollectionsTooltip({ active, payload }) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  return <TooltipBox title={fmtLongDay(p.date)} rows={[['', kes(p.amount)]]} />;
}

// Lime dot with a forest ring and a forest label on the peak day.
function PeakDot({ cx, cy, index, peakIndex, count, amount }) {
  if (index !== peakIndex || cx == null || cy == null) return <g key={`d-${index}`} />;
  const text = kes(amount);
  const w = text.length * 7.4 + 20;
  const pos = index / Math.max(1, count - 1);
  const x = pos > 0.75 ? cx - w + 14 : pos < 0.25 ? cx - 14 : cx - w / 2;
  return (
    <g key={`d-${index}`}>
      <rect x={x} y={cy - 44} width={w} height={28} rx={10} fill={COLORS.forest} />
      <text x={x + w / 2} y={cy - 25} textAnchor="middle" fill={COLORS.lime} fontSize="13" fontWeight="700" fontFamily="var(--font-dm-sans)">{text}</text>
      <circle cx={cx} cy={cy} r={7} fill={COLORS.lime} stroke={COLORS.forest} strokeWidth={3} />
    </g>
  );
}

export default function CollectionsChart({ collections, collectionsTotal, heroTotal, totalCount }) {
  const [range, setRange] = useState(30);
  const reduced = useReducedMotion();
  const series = collections?.[range] || [];
  const total = collectionsTotal?.[range] || 0;
  const peakIndex = series.reduce((best, d, i) => (d.amount > (series[best]?.amount ?? -1) ? i : best), 0);
  const peak = series[peakIndex];
  const activeDays = series.filter((d) => d.amount > 0);

  const toggle = (
    <div role="group" aria-label="Date range" className="flex shrink-0 rounded-[14px] bg-cream p-1">
      {RANGES.map((r) => (
        <button key={r} type="button" onClick={() => setRange(r)} aria-pressed={range === r}
          className={`min-h-11 min-w-11 px-3 rounded-[11px] text-sm font-bold transition-colors ${
            range === r ? 'bg-forest text-lime' : 'text-muted hover:text-ink'
          }`}>
          {r}D
        </button>
      ))}
    </div>
  );

  return (
    <ChartCard labelledBy="collections-title" title="Collections over time" action={toggle}
      subtitle={<>
        <span className="font-bold text-ink">{kes(total)}</span> collected in the last {range} days
      </>}>
      {total === 0 ? (
        <EmptyChart message={heroTotal > 0 ? `No collections in the last ${range} days` : undefined} />
      ) : (
        <>
          <div aria-hidden="true" className="h-[220px] -mx-2">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={series} margin={{ top: 48, right: 16, bottom: 0, left: 0 }} accessibilityLayer={false}>
                <CartesianGrid vertical={false} stroke={COLORS.grid} />
                <XAxis dataKey="date" tickFormatter={fmtDay} tick={AXIS_TICK} tickLine={false} axisLine={false}
                  minTickGap={28} interval="preserveStartEnd" />
                <YAxis tickFormatter={compact} tick={AXIS_TICK} tickLine={false} axisLine={false} width={44} allowDecimals={false} />
                <Tooltip content={<CollectionsTooltip />} cursor={{ stroke: COLORS.forest, strokeDasharray: '3 4' }} />
                <Area type="monotone" dataKey="amount" stroke={COLORS.forest} strokeWidth={3} strokeLinejoin="round" strokeLinecap="round"
                  fill={COLORS.lime} fillOpacity={0.45} isAnimationActive={!reduced}
                  activeDot={{ r: 6, fill: COLORS.lime, stroke: COLORS.forest, strokeWidth: 3 }}
                  dot={(p) => <PeakDot {...p} peakIndex={peakIndex} count={series.length} amount={peak?.amount} />} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
          <table className="sr-only">
            <caption>Amount collected per day, last {range} days. Peak {kes(peak?.amount)} on {peak && fmtLongDay(peak.date)}.</caption>
            <thead><tr><th scope="col">Day</th><th scope="col">Collected</th></tr></thead>
            <tbody>{activeDays.map((d) => <tr key={d.date}><td>{fmtLongDay(d.date)}</td><td>{kes(d.amount)}</td></tr>)}</tbody>
          </table>
        </>
      )}
      {heroTotal !== total && heroTotal > 0 && (
        <p className="mt-4 text-[13px] text-muted">
          {kes(heroTotal)} in total across the {totalCount} transactions shown; the rest is older than {range} days{total === 0 ? '' : ' or undated'}.
        </p>
      )}
    </ChartCard>
  );
}
