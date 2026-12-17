import StatusPill from '../StatusPill';
import RetryButton, { CheckingBadge } from '../RetryButton';
import TxActionMenu from '../TxActionMenu';
import { txMenuItems } from '../TransactionTable';
import { CheckIcon } from '../Icons';
import { kes, maskPhone } from '../format';
import { ChartCard } from './shared';

const when = (iso) => (iso
  ? new Date(iso).toLocaleString('en-KE', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Africa/Nairobi' })
  : 'Date unknown');

// Latest failed/pending payments with a plain-language reason (archived
// failures are left out by the backend). Failed ones get Retry where safe and
// a menu (different number, Archive, View details); pending ones show
// "Checking with M-Pesa" (the list refreshes itself).
// `findTx(id)` returns the full payment row for the menu, if it is loaded.
export default function NeedsAttention({
  attention, outcomes, count, archivedCount = 0, findTx,
  onRetry, onRetryNewNumber, onArchive, onDetails, onOpenSettings, onShowArchived, retryingId,
}) {
  const rows = attention || [];
  const action = (
    <a href="#transactions"
      className="shrink-0 min-h-11 inline-flex items-center px-3 -mr-3 rounded-[12px] text-sm font-bold text-forest underline decoration-lime decoration-2 underline-offset-4 hover:decoration-forest">
      View all
    </a>
  );
  const subtitle = `${outcomes?.pending || 0} pending and ${outcomes?.failed || 0} failed in your latest ${count} payment attempts`;

  return (
    <ChartCard labelledBy="attention-title" title="Needs attention" action={action} subtitle={subtitle}>
      {rows.length === 0 ? (
        <div className="flex items-center gap-3 rounded-[18px] bg-success-bg/60 px-4 py-4">
          <span className="w-9 h-9 rounded-full bg-success-bg text-success-fg flex items-center justify-center shrink-0"><CheckIcon className="w-5 h-5" /></span>
          <p className="text-sm font-bold text-success-fg">{count ? 'Nothing needs attention. All recent payments went through.' : 'Nothing to review yet.'}</p>
        </div>
      ) : (
        <ul className="divide-y divide-rule -my-3">
          {rows.map((r, i) => {
            // The menu works on the full row when it's loaded; else on the summary.
            const full = (r.id && findTx?.(r.id)) || { ...r, failureReason: r.reasonKey, phone: r.phoneLast4, source: 'stk_push' };
            const tx = { ...full, reason: r.reason, phoneLast4: r.phoneLast4 };
            const items = r.status === 'pending' ? [] : txMenuItems(tx, { onRetry: r.retryable ? onRetry : null, onRetryNewNumber, onArchive: r.archivable ? onArchive : null, onDetails });
            return (
              <li key={r.id || i} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3">
                <div className="min-w-[96px] flex-1">
                  <p className="font-mono text-sm text-ink whitespace-nowrap">{maskPhone(r.phoneLast4)}</p>
                  {r.studentName && <p className="truncate text-xs text-ink" title={r.studentName}>{r.studentName}</p>}
                  <p className="text-xs text-muted">{when(r.createdAt)}</p>
                </div>
                <span className="font-bold text-ink whitespace-nowrap">{kes(r.amount)}</span>
                {r.status === 'pending' ? <CheckingBadge /> : <StatusPill status={r.status} />}
                {r.status !== 'pending' && (
                  <div className="basis-full flex flex-wrap items-center justify-between gap-2">
                    <p id={`att-reason-${r.id || i}`} className="text-sm text-muted">
                      {r.reason || 'Payment not completed'}
                      {r.flag === 'mpesa_settings' && onOpenSettings && (
                        <button type="button" onClick={onOpenSettings}
                          className="ml-2 font-bold text-pending-fg underline underline-offset-4">Check M-Pesa settings</button>
                      )}
                    </p>
                    <div className="flex items-center gap-2">
                      {onRetry && r.retryable && r.id && !r.verifyBeforeRetry && (
                        <RetryButton onClick={() => onRetry(tx)} busy={retryingId === r.id} describedBy={`att-reason-${r.id}`} />
                      )}
                      {r.id && <TxActionMenu label={`More actions for payment of ${kes(r.amount)}`} items={items} />}
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {archivedCount > 0 && (
        <p className="mt-5 text-sm text-muted">
          {archivedCount} archived failed payment{archivedCount === 1 ? '' : 's'} not counted here.{' '}
          {onShowArchived && (
            <button type="button" onClick={onShowArchived} className="font-bold text-forest underline decoration-lime decoration-2 underline-offset-4 hover:decoration-forest">
              View archived
            </button>
          )}
        </p>
      )}
    </ChartCard>
  );
}
