// M-Pesa STK result codes → plain-language reasons. The one place that maps
// Safaricom's codes; nothing else should interpret ResultCode/ResultDesc.
//
//   getFailureReason(1032) → { key: 'cancelled', label: 'Cancelled by customer',
//                              customer: 'You cancelled the M-Pesa prompt.', retryable: true }
//
// `label` is for the merchant dashboard, `customer` for the payer. Raw codes are
// stored (resultCode/resultDesc) for support, but never shown to customers.

const REASONS = {
  cancelled: {
    label: 'Cancelled by customer',
    customer: 'You cancelled the M-Pesa prompt. You can try again.',
  },
  insufficient_funds: {
    label: 'Insufficient funds',
    customer: 'The M-Pesa balance wasn’t enough for this payment. Top up or use another number, then try again.',
  },
  wrong_pin: {
    label: 'Wrong PIN entered',
    customer: 'The M-Pesa PIN was incorrect. Please try again.',
  },
  no_response: {
    label: 'No response from phone',
    customer: 'We couldn’t reach your phone, or the prompt wasn’t answered in time. Check your phone is on and has signal, then try again.',
  },
  expired: {
    label: 'Prompt expired',
    customer: 'The M-Pesa prompt expired before it was completed. Please try again.',
  },
  busy: {
    label: 'Another payment in progress',
    customer: 'Another M-Pesa payment is in progress on this phone. Wait a minute, then try again.',
  },
  not_sent: {
    label: 'Prompt could not be sent',
    customer: 'We couldn’t send the M-Pesa prompt to this phone. Please try again in a moment.',
  },
  limit: {
    label: 'M-Pesa limit reached',
    customer: 'This payment is over the M-Pesa transaction limit for this phone.',
  },
  till_mismatch: {
    label: 'Till and store number don’t match (check M-Pesa settings)',
    customer: 'This business’s M-Pesa details need to be corrected, so the payment couldn’t go through. Please contact the business.',
  },
  timed_out: {
    label: 'Timed out (no answer from M-Pesa)',
    customer: 'We didn’t get a result from M-Pesa in time. If money left your account, you’ll get a receipt by SMS. Otherwise, please try again.',
  },
  unknown: {
    label: 'Payment not completed',
    customer: 'The payment wasn’t completed. Please try again.',
  },
};

// Codes Safaricom returns in the STK callback and in the status query.
const CODE_TO_KEY = {
  1: 'insufficient_funds',
  1032: 'cancelled',
  1037: 'no_response',
  1019: 'expired',
  1001: 'busy',
  1025: 'not_sent',
  9999: 'not_sent',
  2001: 'wrong_pin',
  1036: 'not_sent',
  1050: 'limit',
  17: 'limit',
  2002: 'till_mismatch',
};

// Trying again can't fix these: the payer is over a limit, or the merchant's
// M-Pesa settings are wrong.
const NOT_RETRYABLE = new Set(['limit', 'till_mismatch']);

// Status-query answers that mean "no result yet", not a failure.
const STILL_PROCESSING = /being processed|still under processing|500\.001\.1001/i;

function toCode(code) {
  if (code === null || code === undefined || code === '') return null;
  const n = Number(code);
  return Number.isFinite(n) ? n : null;
}

// Some failures arrive with a generic code but a telling description.
function keyFromDesc(desc) {
  const d = String(desc || '').toLowerCase();
  if (!d) return null;
  if (/store number.*do not match/.test(d)) return 'till_mismatch';
  if (/cancel/.test(d)) return 'cancelled';
  if (/insufficient|balance/.test(d)) return 'insufficient_funds';
  if (/initiator information is invalid|wrong pin|invalid pin/.test(d)) return 'wrong_pin';
  if (/timeout|timed out|unreachable|cannot be reached|no response/.test(d)) return 'no_response';
  if (/expired/.test(d)) return 'expired';
  if (/in progress|subscriber lock/.test(d)) return 'busy';
  if (/limit/.test(d)) return 'limit';
  return null;
}

function getFailureReason(code, desc = null) {
  const n = toCode(code);
  const key = (n !== null && CODE_TO_KEY[n]) || keyFromDesc(desc) || 'unknown';
  return { key, ...REASONS[key], retryable: !NOT_RETRYABLE.has(key) };
}

// Plain reason for a stored key (e.g. failureReason: 'cancelled').
function reasonForKey(key) {
  const k = REASONS[key] ? key : 'unknown';
  return { key: k, ...REASONS[k], retryable: !NOT_RETRYABLE.has(k) };
}

// Interprets a Safaricom STK status-query response:
// { outcome: 'success' | 'failed' | 'pending', resultCode, resultDesc }
function interpretQuery(raw = {}) {
  const resultCode = toCode(raw.ResultCode);
  const resultDesc = raw.ResultDesc || raw.errorMessage || null;
  if (resultCode === 0) return { outcome: 'success', resultCode, resultDesc };
  if (resultCode === null) {
    return { outcome: 'pending', resultCode: null, resultDesc };
  }
  if (STILL_PROCESSING.test(String(resultDesc || ''))) return { outcome: 'pending', resultCode, resultDesc };
  return { outcome: 'failed', resultCode, resultDesc };
}

module.exports = { getFailureReason, reasonForKey, interpretQuery, REASONS, STILL_PROCESSING };
