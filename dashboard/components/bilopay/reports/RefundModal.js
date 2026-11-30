'use client';
import { useId, useState } from 'react';
import Modal, { ui, Spinner } from '../Modal';
import { FormAlert } from '../auth/FormBits';
import { apiFetch } from '@/lib/api';
import { AlertIcon } from '../Icons';
import { kes } from '../format';

const REASONS = [
  ['duplicate', 'Paid twice'], ['overpaid', 'Paid too much'], ['cancelled_service', 'Service cancelled'],
  ['customer_request', 'Customer asked'], ['other', 'Other'],
];
const newId = () => (globalThis.crypto?.randomUUID?.() || `${Date.now()}${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '');

// Records a refund. BiloPay doesn't move money: the business sends it back
// from its own M-Pesa first, and this records it.
export default function RefundModal({ user, payment, onClose, onDone }) {
  const id = useId();
  const [requestId] = useState(newId);
  const [amount, setAmount] = useState(String(payment.refundable));
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [status, setStatus] = useState('completed');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function save() {
    setBusy(true); setError('');
    try {
      const r = await apiFetch(user, '/api/refunds', { method: 'POST', body: { paymentId: payment.id, amount, reason, note, status, requestId } });
      onDone(r.status === 'pending' ? `Refund of ${kes(r.amount)} recorded as “to send”` : `Refund of ${kes(r.amount)} recorded`);
    } catch (e) { setError(e.message); setBusy(false); }
  }

  return (
    <Modal titleId={`${id}-t`} eyebrow="Refund" title={`Refund ${payment.receipt || 'payment'}`}
      subtitle={`${kes(payment.amount)} paid on ${payment.date}${payment.invoiceNumber ? ` · ${payment.invoiceNumber}` : ''}`}
      onClose={onClose} busy={busy} alert={error ? <FormAlert>{error}</FormAlert> : null}
      footer={<>
        <button type="button" onClick={onClose} disabled={busy} className={ui.secondary}>Cancel</button>
        <button type="button" onClick={save} disabled={busy} aria-busy={busy || undefined} className={ui.primary}>{busy ? <><Spinner />Saving…</> : 'Record refund'}</button>
      </>}>
      <div className="space-y-5">
        <p className="flex gap-2 rounded-[14px] border border-pending-bg bg-pending-bg/60 px-4 py-3 text-sm text-pending-fg">
          <AlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
          <span><strong>BiloPay doesn’t send the money back.</strong> Reverse the payment in your M-Pesa business portal (or send it from your M-Pesa), then record it here so your reports and receipts are right.</span>
        </p>
        <div>
          <label htmlFor={`${id}-a`} className={ui.label}>Amount (KES)</label>
          <input id={`${id}-a`} inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} className={`${ui.input} font-mono`} aria-describedby={`${id}-ah`} />
          <p id={`${id}-ah`} className="mt-1 text-xs text-muted">Up to {kes(payment.refundable)}{payment.refunded ? ` (${kes(payment.refunded)} already refunded)` : ''}. Whole shillings only.</p>
        </div>
        <div>
          <label htmlFor={`${id}-r`} className={ui.label}>Reason</label>
          <select id={`${id}-r`} value={reason} onChange={(e) => setReason(e.target.value)} className={ui.input}>
            <option value="">Choose a reason</option>
            {REASONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor={`${id}-n`} className={ui.label}>Note {reason !== 'other' && <span className="font-normal text-muted">(optional)</span>}</label>
          <input id={`${id}-n`} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. M-Pesa reversal ref SKL…" className={ui.input} />
        </div>
        <fieldset>
          <legend className={ui.label}>Have you sent the money back?</legend>
          {[['completed', 'Yes, it’s been sent'], ['pending', 'Not yet, I’ll send it later']].map(([v, l]) => (
            <label key={v} className="flex min-h-11 items-center gap-3 text-[15px] text-ink">
              <input type="radio" name={`${id}-s`} value={v} checked={status === v} onChange={() => setStatus(v)} className="h-5 w-5 accent-forest" />{l}
            </label>
          ))}
        </fieldset>
        {payment.invoiceNumber && <p className="text-xs text-muted">The invoice stays as it is. To cancel what’s owed, issue a credit note on {payment.invoiceNumber}.</p>}
      </div>
    </Modal>
  );
}
