'use client';
import { useState } from 'react';
import Modal, { ui, Spinner } from './Modal';
import { FormAlert } from './auth/FormBits';
import StatusPill from './StatusPill';
import { ARCHIVE_REASONS, failureText, fmtDateTime, handlingFor, isArchivedTx, kes, maskPhone } from './format';

const MAX_REASON = 200;

function Summary({ tx }) {
  return (
    <div className="rounded-[18px] bg-tint px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-mono text-ink">{tx.phoneLast4 ? maskPhone(tx.phoneLast4) : maskPhone(tx.phone)}</span>
        <span className="font-bold text-ink">{kes(tx.amount)}</span>
      </div>
      <p className="mt-1 text-muted">{tx.reason || failureText(tx) || 'Payment not completed'}</p>
    </div>
  );
}

// Confirm before archiving a failed payment, with an optional reason.
export function ArchiveDialog({ tx, busy, error, onConfirm, onClose }) {
  const [choice, setChoice] = useState('');
  const [note, setNote] = useState('');
  const reason = [choice, note.trim()].filter(Boolean).join(': ');
  const tooLong = reason.length > MAX_REASON;

  return (
    <Modal titleId="archive-tx-title" eyebrow="Failed payment" title="Archive this payment?" onClose={onClose} busy={busy}
      alert={<FormAlert>{error || (tooLong ? `Keep the reason under ${MAX_REASON} characters.` : null)}</FormAlert>}
      footer={<>
        <button type="button" onClick={onClose} disabled={busy} className={ui.secondary}>Cancel</button>
        <button type="button" data-autofocus onClick={() => onConfirm(reason || null)} disabled={busy || tooLong} className={ui.primary}>
          {busy && <Spinner />}{busy ? 'Archiving…' : 'Archive'}
        </button>
      </>}>
      <p className="text-[15px] text-ink">
        Archive this failed transaction? It will be removed from your active dashboard but remain available in Archived Transactions.
      </p>
      <div className="mt-4"><Summary tx={tx} /></div>
      <div className="mt-5">
        <label htmlFor="archive-reason" className={ui.label}>Reason <span className="font-normal text-muted">(optional)</span></label>
        <select id="archive-reason" value={choice} onChange={(e) => setChoice(e.target.value)} className={ui.input}>
          <option value="">No reason</option>
          {ARCHIVE_REASONS.map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
        <label htmlFor="archive-note" className={`${ui.label} mt-4`}>Note <span className="font-normal text-muted">(optional)</span></label>
        <input id="archive-note" value={note} maxLength={MAX_REASON} onChange={(e) => setNote(e.target.value)} placeholder="e.g. paid at the school office" className={ui.input} />
      </div>
      <p className="mt-4 text-sm text-muted">Nothing is deleted. The payment keeps its status and M-Pesa details, still appears in Reports, and you can restore it at any time.</p>
    </Modal>
  );
}

// Send the prompt to a corrected phone number. A new attempt; the failed one is kept as it was.
export function NewNumberDialog({ tx, busy, error, onConfirm, onClose }) {
  const [phone, setPhone] = useState('');
  const verify = handlingFor(tx).retry === 'verify';
  return (
    <Modal titleId="retry-number-title" eyebrow="Failed payment" title="Send to a different number" onClose={onClose} busy={busy}
      alert={<FormAlert>{error}</FormAlert>}
      footer={<>
        <button type="button" onClick={onClose} disabled={busy} className={ui.secondary}>Cancel</button>
        <button type="button" onClick={() => onConfirm(phone.trim())} disabled={busy || phone.trim().length < 9} className={ui.primary}>
          {busy && <Spinner />}{busy ? 'Sending…' : 'Send M-Pesa prompt'}
        </button>
      </>}>
      <Summary tx={tx} />
      <label htmlFor="retry-phone" className={`${ui.label} mt-5`}>Customer’s M-Pesa number</label>
      <input id="retry-phone" inputMode="tel" autoComplete="off" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0712 345 678" className={ui.input} />
      <p className="mt-3 text-sm text-muted">
        This sends a new prompt for the same amount. The failed attempt stays in your history unchanged.
        {verify && ' Because this payment timed out, we first ask M-Pesa whether it went through, so the customer is never charged twice.'}
      </p>
    </Modal>
  );
}

function Row({ k, children }) {
  return (
    <div className="flex items-start justify-between gap-4 py-2.5">
      <dt className="text-sm text-muted shrink-0">{k}</dt>
      <dd className="min-w-0 text-right text-sm text-ink break-words">{children ?? '—'}</dd>
    </div>
  );
}

// Everything we keep about one payment attempt. `actions`: buttons for the footer.
export function TxDetailsDialog({ tx, onClose, actions }) {
  const archived = isArchivedTx(tx) || (!!tx.archivedAt && tx.archivedView);
  const failed = ['failed', 'timed_out'].includes(tx.status);
  const flag = failed && handlingFor(tx).flag === 'mpesa_settings';
  return (
    <Modal titleId="tx-details-title" eyebrow="Payment details" title={kes(tx.amount)} onClose={onClose}
      footer={<>
        <button type="button" onClick={onClose} className={ui.secondary}>Close</button>
        {actions}
      </>}>
      <div className="flex flex-wrap items-center gap-2">
        <StatusPill status={tx.status} />
        {archived && <span className="inline-flex items-center rounded-full bg-cream px-3 py-1 text-[13px] font-bold text-muted">Archived</span>}
      </div>
      {flag && (
        <p className="mt-4 rounded-[14px] bg-pending-bg px-4 py-3 text-sm font-medium text-pending-fg">
          M-Pesa rejected your Till and store numbers. Check Settings → Payment Settings before retrying.
        </p>
      )}
      <dl className="mt-4 divide-y divide-rule">
        {tx.studentName && <Row k="Student">{tx.studentName}</Row>}
        <Row k="Phone"><span className="font-mono">{tx.phoneLast4 ? maskPhone(tx.phoneLast4) : maskPhone(tx.phone)}</span></Row>
        <Row k="Receipt"><span className="font-mono">{tx.receiptNumber || '—'}</span></Row>
        <Row k="Date">{fmtDateTime(tx.createdAt)}</Row>
        {failed && <Row k="Failure reason">{failureText(tx) || tx.reason}</Row>}
        {failed && (tx.resultCode != null || tx.resultDesc) && (
          <Row k="M-Pesa response">{[tx.resultCode != null ? `Code ${tx.resultCode}` : null, tx.resultDesc].filter(Boolean).join(' · ')}</Row>
        )}
        {tx.failedAt && <Row k="Failed at">{fmtDateTime(tx.failedAt)}</Row>}
        {tx.accountRef && <Row k="Account reference"><span className="font-mono">{tx.accountRef}</span></Row>}
        <Row k="M-Pesa request id"><span className="font-mono text-xs">{tx.id}</span></Row>
        {(tx.attempt || 1) > 1 && <Row k="Attempt">{tx.attempt}</Row>}
        {tx.retryOf && <Row k="Retry of"><span className="font-mono text-xs">{tx.retryOf}</span></Row>}
        {tx.latestRetryId && <Row k="Retried as"><span className="font-mono text-xs">{tx.latestRetryId}</span></Row>}
        {tx.archivedAt && <Row k="Archived">{fmtDateTime(tx.archivedAt)}</Row>}
        {tx.archivedAt && tx.archivedBy && <Row k="Archived by">{tx.archivedBy}</Row>}
        {tx.archivedAt && tx.archiveReason && <Row k="Archive reason">{tx.archiveReason}</Row>}
      </dl>
    </Modal>
  );
}
