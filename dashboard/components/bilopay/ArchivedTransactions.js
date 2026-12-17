'use client';
import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import StatusPill from './StatusPill';
import TxActionMenu from './TxActionMenu';
import { FAILURE_REASONS, fmtDateTime, kes } from './format';

const PAGE = 25;
const COLS = 'grid grid-cols-[1fr_1fr_1.6fr_1.1fr_auto] gap-4 items-center px-6';

// Archived failed payments (backend GET /api/payments/archived): search,
// failure-reason filter, Restore and View details. `version` changes after an
// archive or restore elsewhere on the page, so the list reloads.
export default function ArchivedTransactions({ user, version, restoringId, onRestore, onDetails }) {
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [reason, setReason] = useState('all');
  const [limit, setLimit] = useState(PAGE);
  const [state, setState] = useState({ loading: true, error: null, payments: [], total: 0 });
  const [attempt, setAttempt] = useState(0);

  // Search as you type, without a request per keystroke.
  useEffect(() => {
    const t = setTimeout(() => { setQuery(q.trim()); setLimit(PAGE); }, 300);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    if (!user) return undefined;
    let alive = true;
    const params = new URLSearchParams({ limit: String(limit), offset: '0' });
    if (query) params.set('q', query);
    if (reason !== 'all') params.set('reason', reason);
    apiFetch(user, `/api/payments/archived?${params}`)
      .then((d) => { if (alive) setState({ loading: false, error: null, payments: d.payments || [], total: d.total || 0 }); })
      .catch((e) => { if (alive) setState((s) => ({ ...s, loading: false, error: e.message || 'Couldn’t load archived payments' })); });
    return () => { alive = false; };
  }, [user, query, reason, limit, version, attempt]);

  const busy = state.loading;
  return (
    <div>
      <div className="flex flex-wrap items-end gap-3 px-6 pb-4">
        <div className="flex-1 min-w-[200px]">
          <label htmlFor="arch-search" className="sr-only">Search archived payments</label>
          <input id="arch-search" type="search" value={q} maxLength={60} onChange={(e) => setQ(e.target.value)}
            placeholder="Search receipt, last 4 digits, amount or reference"
            className="w-full min-h-11 px-3 py-2.5 text-sm text-ink placeholder:text-muted border border-line rounded-[14px] focus:ring-[3px] focus:ring-lime focus:border-forest outline-none" />
        </div>
        <div>
          <label htmlFor="arch-reason" className="sr-only">Failure reason</label>
          <select id="arch-reason" value={reason} onChange={(e) => { setReason(e.target.value); setLimit(PAGE); }}
            className="min-h-11 px-3 py-2.5 text-sm text-ink border border-line rounded-[14px] bg-card focus:ring-[3px] focus:ring-lime focus:border-forest outline-none">
            <option value="all">All reasons</option>
            {FAILURE_REASONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </div>
      </div>

      <p className="sr-only" role="status" aria-live="polite">{busy ? 'Loading archived payments' : `${state.total} archived payments`}</p>

      {state.error ? (
        <div role="alert" className="px-6 pb-8 pt-2 text-center">
          <p className="text-sm text-failed-fg">{state.error}</p>
          <button type="button" onClick={() => { setState((s) => ({ ...s, loading: true, error: null })); setAttempt((n) => n + 1); }}
            className="mt-3 min-h-11 px-5 rounded-[14px] bg-forest text-lime font-bold hover:bg-forest-2 transition-colors">Try again</button>
        </div>
      ) : !busy && state.payments.length === 0 ? (
        <p className="px-6 pb-10 pt-4 text-center text-muted">
          {query || reason !== 'all' ? 'No archived payments match.' : 'No archived payments. Archive a failed payment to tidy up your dashboard.'}
        </p>
      ) : (
        <div className="overflow-x-auto" aria-busy={busy}>
          <div role="table" aria-label="Archived transactions" className="min-w-[760px]">
            <div role="row" className={`${COLS} py-3 bg-tint border-y border-rule text-xs font-bold uppercase tracking-[0.12em] text-muted`}>
              <span role="columnheader">Phone</span>
              <span role="columnheader">Amount</span>
              <span role="columnheader">Reason</span>
              <span role="columnheader">Archived</span>
              <span role="columnheader" className="w-[152px]"><span className="sr-only">Actions</span></span>
            </div>
            {state.payments.map((p) => (
              <div role="row" key={p.id} className={`${COLS} py-4 border-b border-rule last:border-b-0`}>
                <span role="cell" className="min-w-0">
                  <span className="block font-mono text-sm text-ink">{p.phone || '—'}</span>
                  {p.studentName && <span className="block mt-0.5 truncate text-xs text-muted" title={p.studentName}>{p.studentName}</span>}
                </span>
                <span role="cell" className="font-bold text-ink whitespace-nowrap">{kes(p.amount)}</span>
                <span role="cell" className="min-w-0">
                  <StatusPill status={p.status} />
                  <span className="block mt-1 text-xs text-muted">{p.failureLabel || 'Payment not completed'}</span>
                  {p.archiveReason && <span className="block mt-0.5 text-xs text-muted italic truncate">“{p.archiveReason}”</span>}
                </span>
                <span role="cell" className="text-sm text-muted">{fmtDateTime(p.archivedAt)}</span>
                <span role="cell" className="w-[152px] flex items-center justify-end gap-2">
                  <button type="button" onClick={() => onRestore(p)} disabled={restoringId === p.id}
                    className="min-h-11 inline-flex items-center px-4 rounded-[12px] border border-forest text-forest text-sm font-bold
                      hover:bg-forest hover:text-lime disabled:opacity-60 disabled:cursor-wait transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-lime">
                    {restoringId === p.id ? 'Restoring…' : 'Restore'}
                  </button>
                  <TxActionMenu label={`More actions for archived payment of ${kes(p.amount)}`}
                    items={[{ key: 'details', label: 'View details', onSelect: () => onDetails({ ...p, archivedView: true }) }]} />
                </span>
              </div>
            ))}
          </div>
          {state.payments.length < state.total && (
            <div className="px-6 py-4 text-center">
              <button type="button" onClick={() => setLimit((n) => Math.min(n + PAGE, 100))} disabled={busy || limit >= 100}
                className="min-h-11 px-5 rounded-[14px] border border-line text-sm font-bold text-ink hover:border-forest disabled:opacity-50">
                {limit >= 100 ? `Showing the newest 100 of ${state.total}. Search to narrow down` : `Show more (${state.total - state.payments.length} more)`}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
