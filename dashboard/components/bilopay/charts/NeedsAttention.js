import StatusPill from '../StatusPill';
import RetryButton, { CheckingBadge } from '../RetryButton';
import { CheckIcon } from '../Icons';
import { kes, maskPhone } from '../format';
import { ChartCard } from './shared';

const when = (iso) => (iso
  ? new Date(iso).toLocaleString('en-KE', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Africa/Nairobi' })
  : 'Date unknown');

// Latest failed/pending payments with a plain-language reason. Failed ones get
// Retry; pending ones show "Checking with M-Pesa" (the list refreshes itself).
export default function NeedsAttention({ attention, outcomes, count, onRetry, retryingId }) {
  const rows = attention || [];
  const action = (
    <a href="#transactions"
      className="shrink-0 min-h-11 inline-flex items-center px-3 -mr-3 rounded-[12px] text-sm font-bold text-forest underline decoration-lime decoration-2 underline-offset-4 hover:decoration-forest">
      View all
    </a>
  );

  return (
    <ChartCard labelledBy="attention-title" title="Needs attention" action={action}
      subtitle={`${outcomes?.pending || 0} pending and ${outcomes?.failed || 0} failed in the ${count} shown`}>
      {rows.length === 0 ? (
        <div className="flex items-center gap-3 rounded-[18px] bg-success-bg/60 px-4 py-4">
          <span className="w-9 h-9 rounded-full bg-success-bg text-success-fg flex items-center justify-center shrink-0"><CheckIcon className="w-5 h-5" /></span>
          <p className="text-sm font-bold text-success-fg">{count ? 'Nothing needs attention. All recent payments went through.' : 'Nothing to review yet.'}</p>
        </div>
      ) : (
        <ul className="divide-y divide-rule -my-3">
          {rows.map((r, i) => (
            <li key={r.id || i} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3">
              <div className="min-w-[96px] flex-1">
                <p className="font-mono text-sm text-ink whitespace-nowrap">{maskPhone(r.phoneLast4)}</p>
                <p className="text-xs text-muted">{when(r.createdAt)}</p>
              </div>
              <span className="font-bold text-ink whitespace-nowrap">{kes(r.amount)}</span>
              {r.status === 'pending' ? <CheckingBadge /> : <StatusPill status={r.status} />}
              {r.status !== 'pending' && (
                <div className="basis-full flex flex-wrap items-center justify-between gap-2">
                  <p id={`att-reason-${r.id || i}`} className="text-sm text-muted">{r.reason || 'Payment not completed'}</p>
                  {onRetry && r.retryable && r.id && (
                    <RetryButton onClick={() => onRetry({ id: r.id })} busy={retryingId === r.id} describedBy={`att-reason-${r.id}`} />
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </ChartCard>
  );
}
