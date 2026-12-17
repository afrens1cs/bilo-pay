'use client';
import { useDashboardStats } from '@/lib/useDashboardStats';
import CollectionsChart from './CollectionsChart';
import OutcomesDonut from './OutcomesDonut';
import PaymentsPerDayChart from './PaymentsPerDayChart';
import NeedsAttention from './NeedsAttention';

function Skeleton() {
  return (
    <div className="rounded-[24px] bg-card border border-line p-7" aria-hidden="true">
      <div className="h-5 w-40 rounded-full bg-cream" />
      <div className="mt-2 h-4 w-56 rounded-full bg-cream" />
      <div className="mt-6 h-[160px] rounded-[18px] bg-tint" />
    </div>
  );
}

// Right-hand chart stack. On xl it sits in column 2 across the first three rows
// and stays in view (sticky) while the transactions table scrolls; if the stack
// is taller than the window it scrolls on its own so no chart is unreachable.
// `refreshKey` changes whenever a payment changes, so the charts follow the live table.
// `actions`: payment actions passed through to Needs attention (retry, archive, details…).
export default function ChartsAside({ user, heroTotal, refreshKey, onRetry, retryingId, actions = {} }) {
  const { data, error, loading, retry } = useDashboardStats(user, refreshKey);

  return (
    <aside aria-label="Payment charts" aria-busy={loading}
      className="flex flex-col gap-6 min-w-0 xl:col-start-2 xl:row-start-1 xl:row-span-3 xl:sticky xl:top-6 xl:self-start
        xl:max-h-[calc(100vh-48px)] xl:overflow-y-auto xl:overscroll-contain xl:-m-1 xl:p-1">
      {loading && <><Skeleton /><Skeleton /></>}

      {!loading && error && (
        <div role="alert" className="rounded-[24px] bg-card border border-line p-7">
          <p className="font-display font-extrabold text-xl text-ink">Charts unavailable</p>
          <p className="mt-1 text-sm text-muted">{error}</p>
          <button type="button" onClick={retry}
            className="mt-4 min-h-11 px-5 rounded-[14px] bg-forest text-lime font-bold hover:bg-forest-2 transition-colors">
            Try again
          </button>
        </div>
      )}

      {!loading && data && (
        <>
          <CollectionsChart collections={data.collections} collectionsTotal={data.collectionsTotal}
            heroTotal={heroTotal} totalCount={data.totals.count} />
          <OutcomesDonut outcomes={data.outcomes} count={data.totals.count} />
          <PaymentsPerDayChart perDay={data.perDay} />
          <NeedsAttention attention={data.attention} outcomes={data.outcomes} count={data.totals.count}
            archivedCount={data.archived?.failed || 0} onRetry={onRetry} retryingId={retryingId} {...actions} />
        </>
      )}
    </aside>
  );
}
