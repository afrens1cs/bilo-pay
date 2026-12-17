import StatusPill from './StatusPill';
import RetryButton, { CheckingBadge } from './RetryButton';
import TxActionMenu from './TxActionMenu';
import { canRetry, failureText, handlingFor, isArchivableTx, kes, maskPhone } from './format';

const COLS = 'grid grid-cols-[1.1fr_1fr_1.1fr_1.6fr_auto] gap-4 items-center px-6';

export const TX_FILTERS = [
  ['all', 'All transactions'],
  ['success', 'Successful'],
  ['pending', 'Pending'],
  ['failed', 'Failed'],
  ['archived', 'Archived'],
];

const matches = (tx, filter) => (filter === 'all' ? true
  : filter === 'failed' ? ['failed', 'timed_out'].includes(tx.status)
    : tx.status === filter);

// The action menu for one payment: Retry where safe, send to a corrected
// number, Archive (failed only), View details. Exported for Needs attention.
export function txMenuItems(tx, { onRetry, onRetryNewNumber, onArchive, onDetails }) {
  const h = handlingFor(tx);
  const failed = ['failed', 'timed_out'].includes(tx.status);
  return [
    onRetry && canRetry(tx) && {
      key: 'retry', label: h.retry === 'verify' ? 'Check with M-Pesa and retry' : 'Retry',
      hint: h.retry === 'verify' ? 'We confirm it didn’t go through first' : 'Sends the prompt to the same number',
      onSelect: () => onRetry(tx),
    },
    onRetryNewNumber && failed && tx.source === 'stk_push' && h.retry !== 'no' && !tx.latestRetryId && {
      key: 'number', label: 'Send to a different number', hint: h.suggestNewNumber ? 'The number may be wrong' : null,
      onSelect: () => onRetryNewNumber(tx),
    },
    onArchive && isArchivableTx(tx) && { key: 'archive', label: 'Archive', hint: 'Hide it from the dashboard', onSelect: () => onArchive(tx) },
    onDetails && { key: 'details', label: 'View details', onSelect: () => onDetails(tx) },
  ].filter(Boolean);
}

// `txns`: the active payments (archived failures already left out).
// `filter` / `onFilter`: the chips; 'archived' shows `archivedPanel` instead.
// `onRetry(tx)` re-sends the prompt; `retryingId` is the payment being retried.
export default function TransactionTable({
  txns, filter = 'all', onFilter, archivedPanel, onRetry, onRetryNewNumber, onArchive, onDetails, retryingId,
}) {
  const shown = filter === 'archived' ? [] : txns.filter((t) => matches(t, filter));
  const menu = { onRetry, onRetryNewNumber, onArchive, onDetails };

  return (
    <section id="transactions" aria-labelledby="transactions-title" className="scroll-mt-6 rounded-[24px] bg-card border border-line overflow-hidden">
      <header className="flex flex-wrap items-baseline justify-between gap-3 px-6 pt-5 pb-3">
        <h2 id="transactions-title" className="font-display font-extrabold text-2xl text-ink">
          {filter === 'archived' ? 'Archived transactions' : 'Recent transactions'}
        </h2>
        {filter !== 'archived' && <span className="text-sm text-muted">{shown.length} shown</span>}
      </header>

      {onFilter && (
        <div role="group" aria-label="Filter transactions" className="flex flex-wrap gap-1.5 px-6 pb-4">
          {TX_FILTERS.map(([id, label]) => (
            <button key={id} type="button" onClick={() => onFilter(id)} aria-pressed={filter === id}
              className={`min-h-9 px-4 py-1.5 rounded-full text-[13px] font-bold transition-colors ${filter === id ? 'bg-forest text-lime' : 'bg-cream text-muted hover:bg-sand'}`}>
              {label}
            </button>
          ))}
        </div>
      )}

      {filter === 'archived' ? archivedPanel : shown.length === 0 ? (
        <p className="px-6 pb-10 pt-4 text-center text-muted">
          {txns.length === 0 ? 'No transactions yet.' : 'No transactions match this filter in the latest 20.'}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <div role="table" aria-label="Recent transactions" className="min-w-[760px]">
            <div role="row" className={`${COLS} py-3 bg-tint border-y border-rule text-xs font-bold uppercase tracking-[0.12em] text-muted`}>
              <span role="columnheader">Phone</span>
              <span role="columnheader">Amount</span>
              <span role="columnheader">Receipt</span>
              <span role="columnheader">Status</span>
              <span role="columnheader" className="w-[152px]"><span className="sr-only">Actions</span></span>
            </div>
            {shown.map((tx, i) => {
              const id = tx.id || tx.checkoutRequestId || `row-${i}`;
              const reason = failureText(tx);
              const reasonId = `reason-${id}`;
              const flag = ['failed', 'timed_out'].includes(tx.status) && handlingFor(tx).flag === 'mpesa_settings';
              return (
                <div role="row" key={id} className={`${COLS} py-4 border-b border-rule last:border-b-0`}>
                  <span role="cell" className="min-w-0">
                    <span className="block font-mono text-sm text-ink">{maskPhone(tx.phone)}</span>
                    {tx.studentName && <span className="block mt-0.5 truncate text-xs text-muted" title={tx.studentName}>{tx.studentName}</span>}
                  </span>
                  <span role="cell" className="font-bold text-ink whitespace-nowrap">{kes(tx.amount)}</span>
                  <span role="cell" className="font-mono text-sm text-muted truncate">{tx.receiptNumber || '—'}</span>
                  <span role="cell" className="min-w-0">
                    {tx.status === 'pending' ? <CheckingBadge /> : <StatusPill status={tx.status} />}
                    {reason && tx.status !== 'pending' && (
                      <span id={reasonId} className="block mt-1 text-xs text-muted">{reason}</span>
                    )}
                    {flag && <span className="block mt-1 text-xs font-semibold text-pending-fg">Check your M-Pesa settings</span>}
                    {tx.latestRetryId && <span className="block mt-1 text-xs text-muted">Retried</span>}
                  </span>
                  <span role="cell" className="w-[152px] flex items-center justify-end gap-2">
                    {onRetry && canRetry(tx) && handlingFor(tx).retry === 'yes' && (
                      <RetryButton onClick={() => onRetry(tx)} busy={retryingId === id} describedBy={reasonId} />
                    )}
                    <TxActionMenu label={`More actions for payment of ${kes(tx.amount)}`} items={txMenuItems(tx, menu)} />
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
