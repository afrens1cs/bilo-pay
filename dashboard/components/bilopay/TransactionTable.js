import StatusPill from './StatusPill';
import RetryButton, { CheckingBadge } from './RetryButton';
import { canRetry, failureText, maskPhone } from './format';

const COLS = 'grid grid-cols-[1.1fr_1fr_1.1fr_1.6fr_auto] gap-4 items-center px-6';

// `onRetry(tx)` re-sends the prompt for a failed payment; `retryingId` is the
// checkoutRequestId currently being retried.
export default function TransactionTable({ txns, onRetry, retryingId }) {
  return (
    <section id="transactions" aria-labelledby="transactions-title" className="scroll-mt-6 rounded-[24px] bg-card border border-line overflow-hidden">
      <header className="flex items-baseline justify-between gap-3 px-6 py-5">
        <h2 id="transactions-title" className="font-display font-extrabold text-2xl text-ink">Recent transactions</h2>
        <span className="text-sm text-muted">{txns.length} shown</span>
      </header>

      {txns.length === 0 ? (
        <p className="px-6 pb-10 pt-4 text-center text-muted">No transactions yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <div role="table" aria-label="Recent transactions" className="min-w-[720px]">
            <div role="row" className={`${COLS} py-3 bg-tint border-y border-rule text-xs font-bold uppercase tracking-[0.12em] text-muted`}>
              <span role="columnheader">Phone</span>
              <span role="columnheader">Amount</span>
              <span role="columnheader">Receipt</span>
              <span role="columnheader">Status</span>
              <span role="columnheader" className="w-[104px]"><span className="sr-only">Action</span></span>
            </div>
            {txns.map((tx, i) => {
              const id = tx.id || tx.checkoutRequestId || `row-${i}`;
              const reason = failureText(tx);
              const reasonId = `reason-${id}`;
              return (
                <div role="row" key={id} className={`${COLS} py-4 border-b border-rule last:border-b-0`}>
                  <span role="cell" className="font-mono text-sm text-ink">{maskPhone(tx.phone)}</span>
                  <span role="cell" className="font-bold text-ink whitespace-nowrap">KES {(tx.amount || 0).toLocaleString()}</span>
                  <span role="cell" className="font-mono text-sm text-muted truncate">{tx.receiptNumber || '—'}</span>
                  <span role="cell" className="min-w-0">
                    {tx.status === 'pending' ? <CheckingBadge /> : <StatusPill status={tx.status} />}
                    {reason && tx.status !== 'pending' && (
                      <span id={reasonId} className="block mt-1 text-xs text-muted">{reason}</span>
                    )}
                    {tx.latestRetryId && <span className="block mt-1 text-xs text-muted">Retried</span>}
                  </span>
                  <span role="cell" className="w-[104px] flex justify-end">
                    {onRetry && canRetry(tx) && (
                      <RetryButton onClick={() => onRetry(tx)} busy={retryingId === id} describedBy={reasonId} />
                    )}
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
