// Parses and validates a Safaricom STK Push result callback
// (POST /api/mpesa/callback). Pure: no I/O, so it is unit-tested directly.
//
// Expected shape (Daraja M-Pesa Express):
//   { Body: { stkCallback: {
//       MerchantRequestID: '29115-34620561-1', CheckoutRequestID: 'ws_CO_191220191020363925',
//       ResultCode: 0, ResultDesc: 'The service request is processed successfully.',
//       CallbackMetadata: { Item: [ { Name: 'Amount', Value: 1 }, { Name: 'MpesaReceiptNumber', Value: 'NLJ7RT61SV' },
//                                   { Name: 'TransactionDate', Value: 20191219102115 }, { Name: 'PhoneNumber', Value: 254708374149 } ] } } } }
// CallbackMetadata is present only on success (ResultCode 0).

const crypto = require('crypto');

const ID_RE = /^[A-Za-z0-9_-]{1,100}$/;
const RECEIPT_RE = /^[A-Za-z0-9]{6,20}$/;
const MAX_DESC = 300;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function toResultCode(v) {
  if (typeof v === 'number' && Number.isInteger(v)) return v;
  if (typeof v === 'string' && /^-?\d{1,9}$/.test(v.trim())) return Number(v.trim());
  return null;
}

// -> { ok: true, callback } | { ok: false, error }
function parseStkCallback(body) {
  if (!isPlainObject(body)) return { ok: false, error: 'body must be a JSON object' };
  const cb = isPlainObject(body.Body) ? body.Body.stkCallback : undefined;
  if (!isPlainObject(cb)) return { ok: false, error: 'missing Body.stkCallback' };

  const checkoutRequestId = cb.CheckoutRequestID;
  if (typeof checkoutRequestId !== 'string' || !ID_RE.test(checkoutRequestId)) {
    return { ok: false, error: 'missing or invalid CheckoutRequestID' };
  }
  const merchantRequestId = cb.MerchantRequestID;
  if (typeof merchantRequestId !== 'string' || !ID_RE.test(merchantRequestId)) {
    return { ok: false, error: 'missing or invalid MerchantRequestID' };
  }
  const resultCode = toResultCode(cb.ResultCode);
  if (resultCode === null) return { ok: false, error: 'missing or invalid ResultCode' };
  if (cb.ResultDesc !== undefined && typeof cb.ResultDesc !== 'string') {
    return { ok: false, error: 'invalid ResultDesc' };
  }
  const resultDesc = cb.ResultDesc ? cb.ResultDesc.slice(0, MAX_DESC) : null;

  const callback = { checkoutRequestId, merchantRequestId, resultCode, resultDesc, amount: null, receiptNumber: null, phone: null, transactionDate: null };
  if (resultCode !== 0) return { ok: true, callback };

  // Success: the payment details are required.
  const items = isPlainObject(cb.CallbackMetadata) ? cb.CallbackMetadata.Item : undefined;
  if (!Array.isArray(items)) return { ok: false, error: 'success without CallbackMetadata.Item' };
  const get = (name) => items.find((i) => isPlainObject(i) && i.Name === name)?.Value;

  const amount = Number(get('Amount'));
  if (!Number.isFinite(amount) || amount <= 0) return { ok: false, error: 'success without a valid Amount' };
  const receipt = get('MpesaReceiptNumber');
  if (typeof receipt !== 'string' || !RECEIPT_RE.test(receipt)) {
    return { ok: false, error: 'success without a valid MpesaReceiptNumber' };
  }
  const phone = get('PhoneNumber');
  const txDate = get('TransactionDate');

  callback.amount = amount;
  callback.receiptNumber = receipt.toUpperCase();
  callback.phone = phone === undefined || phone === null ? null : String(phone);
  callback.transactionDate = txDate === undefined || txDate === null ? null : String(txDate);
  return { ok: true, callback };
}

// A copy of the payload safe to store: the payer's phone number removed.
function redactPayload(body) {
  let copy;
  try { copy = JSON.parse(JSON.stringify(body ?? null)); } catch { return null; }
  const items = copy?.Body?.stkCallback?.CallbackMetadata?.Item;
  if (Array.isArray(items)) {
    for (const i of items) if (isPlainObject(i) && i.Name === 'PhoneNumber') i.Value = '[redacted]';
  }
  return copy;
}

// Identifies a delivery: the same callback delivered twice hashes the same.
function payloadHash(storedPayload) {
  return crypto.createHash('sha256').update(JSON.stringify(storedPayload)).digest('hex');
}

module.exports = { parseStkCallback, redactPayload, payloadHash };
