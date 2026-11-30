// Phones are stored pre-masked (e.g. "********5678"); show only the last 4 digits.
export function maskPhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length < 4) return '—';
  return `•••• ${digits.slice(-4)}`;
}

export function kes(n) {
  return `KES ${Number(n || 0).toLocaleString('en-KE')}`;
}

// Mirrors the backend's retry rules (services/paymentRetry.js): a failed or
// timed-out M-Pesa prompt that hasn't been retried yet, at most 3 retries per
// payment, and only if the backend kept the payer's (encrypted) number.
export const MAX_RETRIES = 3;
export function canRetry(tx) {
  return ['failed', 'timed_out'].includes(tx?.status) && tx.source === 'stk_push' && !!tx.phoneEnc
    && (tx.attempt || 1) <= MAX_RETRIES && !tx.latestRetryId && !(tx.retryCount > 0);
}

// Plain-language reason for a failed payment. The backend stores it as
// `failureLabel` (lib/mpesaResultCodes.js); never show raw M-Pesa codes.
export function failureText(tx) {
  if (!tx) return null;
  if (tx.status === 'pending') return 'Checking with M-Pesa';
  if (!['failed', 'timed_out'].includes(tx.status)) return null;
  return tx.failureLabel || (tx.status === 'timed_out' ? 'Timed out (no answer from M-Pesa)' : 'Payment not completed');
}

// Calendar helpers for invoice dates stored as 'YYYY-MM-DD' (Kenya time).
export function todayYmd() {
  return new Date(Date.now() + 3 * 3600 * 1000).toISOString().slice(0, 10);
}
export function fmtDate(ymd, opts = { day: 'numeric', month: 'short', year: 'numeric' }) {
  if (!ymd) return '—';
  const d = typeof ymd === 'string' && ymd.length === 10 ? new Date(`${ymd}T09:00:00Z`) : (ymd?.toDate ? ymd.toDate() : new Date(ymd));
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('en-KE', { ...opts, timeZone: 'Africa/Nairobi' });
}
export const balanceOf = (inv) => Math.max(0, Number(inv?.amountDue || 0) - Number(inv?.amountPaid || 0));
export const isOpenInvoice = (inv) => ['sent', 'partial'].includes(inv?.status) && balanceOf(inv) > 0;
export const isOverdue = (inv, today = todayYmd()) => isOpenInvoice(inv) && !!inv.dueDate && String(inv.dueDate).slice(0, 10) < today;
