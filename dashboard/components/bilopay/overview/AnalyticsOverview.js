'use client';
import { useState } from 'react';
import { useAnalytics } from '@/lib/useAnalytics';
import { useDashboardStats } from '@/lib/useDashboardStats';
import OutcomesDonut from '../charts/OutcomesDonut';
import NeedsAttention from '../charts/NeedsAttention';
import KpiCards from './KpiCards';
import CollectionsExpensesChart from './CollectionsExpensesChart';
import SurplusChart from './SurplusChart';
import ProjectionsCard from './ProjectionsCard';
import PaymentsPerPeriodChart from './PaymentsPerPeriodChart';
import AgeingChart from './AgeingChart';
import { RangeTabs } from './shared';

function Skeleton({ className = '' }) {
  return (
    <div className={`rounded-[24px] bg-card border border-line p-6 ${className}`} aria-hidden="true">
      <div className="h-4 w-32 rounded-full bg-cream" />
      <div className="mt-3 h-8 w-40 rounded-full bg-tint" />
    </div>
  );
}

// Everything above the transactions table: one range selector drives the cards
// and charts; the page scrolls as one (no inner scroll areas). Mobile: one
// column; tablet: two; wide screens: six cards in a row and charts in pairs.
export default function AnalyticsOverview({ user, refreshKey, attentionActions = {}, onRetry, retryingId, onOpenOverdue, onOpenExpenses }) {
  const [range, setRange] = useState('30d');
  const { data, error, loading, retry } = useAnalytics(user, range, refreshKey);
  const stats = useDashboardStats(user, refreshKey); // latest attempts for Needs attention

  return (
    <section aria-labelledby="numbers-title" aria-busy={loading} className="@container space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="numbers-title" className="font-display font-extrabold text-2xl text-ink">Your numbers</h2>
          <p className="mt-1 text-sm text-muted">
            {data ? <>{data.range.name}: <span className="font-bold text-ink">{data.range.label}</span></> : 'Loading…'} · KES · Nairobi time
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {onOpenExpenses && (
            <button type="button" onClick={onOpenExpenses}
              className="min-h-11 px-4 rounded-[14px] border-[1.5px] border-field bg-card text-sm font-bold text-ink hover:border-forest transition-colors">
              Add expense
            </button>
          )}
          <RangeTabs value={range} onChange={setRange} />
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-[18px] bg-failed-bg px-5 py-4 flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm font-bold text-failed-fg">{error}</p>
          <button type="button" onClick={retry} className="min-h-10 px-4 rounded-[12px] bg-forest text-lime text-sm font-bold">Try again</button>
        </div>
      )}

      {!data && loading && (
        <div className="grid gap-4 @min-[640px]:gap-6 grid-cols-1 @min-[500px]:grid-cols-2 @min-[860px]:grid-cols-3 @min-[1480px]:grid-cols-6">
          {Array.from({ length: 6 }, (_, i) => <Skeleton key={i} />)}
        </div>
      )}

      {data && (
        <div className={`space-y-6 transition-opacity ${loading ? 'opacity-60' : ''}`}>
          <KpiCards cards={data.cards} />
          <div className="grid gap-6 grid-cols-1 @min-[900px]:grid-cols-2 @min-[1640px]:grid-cols-3 items-start">
            <div className="@min-[900px]:col-span-2 @min-[1640px]:col-span-3">
              <CollectionsExpensesChart series={data.series} range={data.range} hasExpenses={data.cards.expenses.available} />
            </div>
            <SurplusChart surplus={data.surplus} today={data.today} />
            <ProjectionsCard projections={data.projections} />
            <OutcomesDonut outcomes={data.outcomes} count={data.outcomes.success + data.outcomes.pending + data.outcomes.failed}
              subtitle={`${data.range.label} · a payment and its retries count once`} />
            <PaymentsPerPeriodChart series={data.series} range={data.range} />
            <AgeingChart ageing={data.ageing} onOpenOverdue={onOpenOverdue} />
            {stats.data && (
              <NeedsAttention attention={stats.data.attention} outcomes={stats.data.outcomes} count={stats.data.totals.count}
                archivedCount={stats.data.archived?.failed || 0} onRetry={onRetry} retryingId={retryingId} {...attentionActions} />
            )}
          </div>
        </div>
      )}
    </section>
  );
}
