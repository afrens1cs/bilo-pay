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
    && (tx.attempt || 1) <= MAX_RETRIES && !tx.latestRetryId && !(tx.retryCount > 0)
    && !isArchivedTx(tx) && handlingFor(tx).retry !== 'no';
}

// ── Archiving (mirrors backend/src/lib/txArchive.js) ──────────────────────────
// Archiving hides a failed or timed-out attempt from the active dashboard; it
// never changes its status. A late M-Pesa success makes it a normal payment again.
const ARCHIVABLE = ['failed', 'timed_out'];
export const isArchivedTx = (tx) => !!tx?.archivedAt && ARCHIVABLE.includes(tx?.status);
export const isArchivableTx = (tx) => ARCHIVABLE.includes(tx?.status) && !isArchivedTx(tx);

// retry: 'yes' | 'verify' (M-Pesa is asked first) | 'no'; flag: settings to fix.
const HANDLING = {
  cancelled: { retry: 'yes' },
  wrong_pin: { retry: 'yes' },
  insufficient_funds: { retry: 'yes' },
  no_response: { retry: 'yes' },
  expired: { retry: 'yes' },
  busy: { retry: 'yes' },
  not_sent: { retry: 'yes', suggestNewNumber: true },
  limit: { retry: 'no' },
  till_mismatch: { retry: 'yes', flag: 'mpesa_settings' },
  timed_out: { retry: 'verify' },
  unknown: { retry: 'yes' },
};
export function handlingFor(tx) {
  const key = tx?.status === 'timed_out' ? 'timed_out' : (HANDLING[tx?.failureReason] ? tx.failureReason : 'unknown');
  return { reasonKey: key, ...HANDLING[key] };
}

// Failure-reason filter for the Archived view (keys from backend lib/mpesaResultCodes.js).
export const FAILURE_REASONS = [
  ['cancelled', 'Cancelled by customer'],
  ['not_sent', 'Prompt could not be sent'],
  ['no_response', 'No response from phone'],
  ['timed_out', 'Timed out'],
  ['insufficient_funds', 'Insufficient funds'],
  ['wrong_pin', 'Wrong PIN entered'],
  ['expired', 'Prompt expired'],
  ['busy', 'Another payment in progress'],
  ['limit', 'M-Pesa limit reached'],
  ['till_mismatch', 'Till and store number don’t match'],
  ['unknown', 'Other / unknown'],
];

// Suggested reasons in the archive dialog (free text is allowed too).
export const ARCHIVE_REASONS = [
  'Customer cancelled',
  'Wrong phone number',
  'Customer paid another way',
  'Duplicate attempt',
  'No longer needed',
];

export function fmtDateTime(v) {
  if (!v) return '—';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? '—'
    : d.toLocaleString('en-KE', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'Africa/Nairobi' });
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
