// Safaricom STK Push result callbacks: store first, then process, with retries.
//
//   1. storeCallback()        writes the callback to mpesa_callback_events. The
//                             route answers Safaricom "Accepted" only after this
//                             insert has committed (503 if it can't be stored).
//   2. processCallbackEvent() leases one event, matches it to OUR STK attempt
//                             (CheckoutRequestID + MerchantRequestID + amount)
//                             and records the outcome through the idempotent
//                             paths in mpesaPayments.js. A callback that does not
//                             match is quarantined and never touches a payment.
//   3. processDueCallbackEvents() (every minute, server.js) retries events whose
//                             processing failed or whose worker died mid-way,
//                             with backoff, until MAX_ATTEMPTS, then marks them
//                             `dead` and logs [RECONCILE].
//
// Because every step is idempotent, an event processed twice (retry after a
// crash between recording the payment and marking the event processed, or two
// deliveries of the same result) changes the payment once and runs its side
// effects (receipt email, QuickBooks, school webhook, GHL) once.

const db = require('../config/db');
const payments = require('./mpesaPayments');
const ghl = require('./ghl');
const { auditEvent } = require('./audit');
const { encrypt, decrypt } = require('../lib/secretBox');
const { parseStkCallback, redactPayload, payloadHash } = require('../lib/stkCallback');

const LEASE_SEC = 120;
// Wait before retry n (1-based); the last value repeats. ~29 h in total.
const BACKOFF_SEC = [30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400, 28800, 43200];
const MAX_ATTEMPTS = BACKOFF_SEC.length;

// Writes the callback. Returns { id, duplicate, status }. Throws if the
// database can't take it (the caller must then NOT acknowledge Safaricom).
// `parsed` is parseStkCallback(body); an invalid one is stored as `rejected`.
async function storeCallback({ body, parsed, ip = null }) {
  const payload = redactPayload(body) ?? { unparseable: true };
  const sha = payloadHash(payload);
  const cb = parsed.ok ? parsed.callback : null;

  let phoneEnc = null;
  if (cb?.phone) {
    try { phoneEnc = encrypt(cb.phone); } catch (e) {
      console.warn(`[MpesaCallback] Could not encrypt payer phone (${e.message}) — stored without it`);
    }
  }

  const row = await db.one(
    `insert into mpesa_callback_events
       (checkout_request_id, merchant_request_id, result_code, payload, payload_sha256,
        phone_enc, source_ip, status, status_reason)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     on conflict (payload_sha256) do nothing
     returning id, status`,
    [cb?.checkoutRequestId ?? null, cb?.merchantRequestId ?? null, cb?.resultCode ?? null,
      JSON.stringify(payload), sha, phoneEnc, ip ? String(ip).slice(0, 64) : null,
      parsed.ok ? 'received' : 'rejected', parsed.ok ? null : String(parsed.error).slice(0, 200)]);
  if (row) return { id: row.id, duplicate: false, status: row.status };

  const existing = await db.one('select id, status from mpesa_callback_events where payload_sha256 = $1', [sha]);
  return { id: existing.id, duplicate: true, status: existing.status };
}

// Claims an event for processing. Null if it is not due, already done, or
// another worker holds a live lease on it.
async function lease(id) {
  return db.one(
    `update mpesa_callback_events
        set status = 'processing', attempts = attempts + 1, locked_until = now() + make_interval(secs => $2)
      where id = $1
        and ((status in ('received', 'failed') and next_attempt_at <= now())
             or (status = 'processing' and locked_until < now()))
      returning *`,
    [id, LEASE_SEC]);
}

async function processCallbackEvent(id) {
  const ev = await lease(id);
  if (!ev) return { skipped: true };

  let result;
  try {
    result = await applyCallback(ev);
  } catch (e) {
    const dead = ev.attempts >= MAX_ATTEMPTS;
    const delay = BACKOFF_SEC[Math.min(ev.attempts, BACKOFF_SEC.length) - 1];
    await db.query(
      `update mpesa_callback_events
          set status = $2, last_error = $3, locked_until = null,
              next_attempt_at = now() + make_interval(secs => $4)
        where id = $1`,
      [id, dead ? 'dead' : 'failed', String(e.message).slice(0, 500), delay]);
    if (dead) {
      console.error(`[RECONCILE] M-Pesa callback event ${id} (${ev.checkoutRequestId}) gave up after ${ev.attempts} attempts: ${e.message}`);
    } else {
      console.warn(`[MpesaCallback] Event ${id} attempt ${ev.attempts} failed (${e.message}); retry in ${delay}s`);
    }
    return { status: dead ? 'dead' : 'failed', error: e.message };
  }

  await db.update('mpesa_callback_events', { id }, {
    status: result.status,
    outcome: result.outcome || null,
    statusReason: result.reason || null,
    transactionId: result.transactionId || null,
    businessId: result.businessId || null,
    lastError: null,
    lockedUntil: null,
    processedAt: db.NOW,
  }, { returning: null });
  return result;
}

// Matches the event to our STK attempt and records the outcome. Throws on a
// transient failure (the event is retried); returns quarantine for a callback
// that must never be applied.
async function applyCallback(ev) {
  const parsed = parseStkCallback(ev.payload);
  if (!parsed.ok) return quarantine(ev, `invalid_payload: ${parsed.error}`);
  const cb = parsed.callback;

  const tx = await db.one('select * from transactions where id = $1', [cb.checkoutRequestId]);
  if (!tx) return quarantine(ev, 'unknown_checkout_request');
  if (tx.source !== 'stk_push') return quarantine(ev, 'not_an_stk_transaction', tx);
  if (!tx.merchantRequestId || tx.merchantRequestId !== cb.merchantRequestId) {
    return quarantine(ev, 'merchant_request_mismatch', tx);
  }

  const base = { status: 'processed', transactionId: tx.id, businessId: tx.businessId };
  console.log(`[Callback] Processing ${tx.id} ResultCode=${cb.resultCode}`);

  if (cb.resultCode !== 0) {
    const changed = await payments.recordStkFailure({
      txId: tx.id, businessId: tx.businessId, resultCode: cb.resultCode, resultDesc: cb.resultDesc, source: 'callback',
    });
    return { ...base, outcome: changed ? 'recorded_failure' : 'no_change' };
  }

  // An STK push charges exactly what we asked for; anything else is not ours to apply.
  if (Number(tx.amount) !== cb.amount) return quarantine(ev, `amount_mismatch: requested ${tx.amount}, callback ${cb.amount}`, tx);

  const r = await payments.recordStkSuccess({
    businessId: tx.businessId,
    txData: { ...tx, checkoutRequestId: tx.id },
    receiptNumber: cb.receiptNumber,
    amount: cb.amount,
    merchantRequestId: cb.merchantRequestId,
    source: 'callback',
  });
  await syncGhlContact(tx, ev, cb);
  return { ...base, outcome: r.claimed ? 'recorded_success' : 'already_recorded' };
}

async function quarantine(ev, reason, tx = null) {
  console.error(`[RECONCILE] M-Pesa callback event ${ev.id} quarantined (${reason}) for CheckoutRequestID ${ev.checkoutRequestId || '-'}`);
  if (tx) {
    await auditEvent(tx.businessId, 'mpesa_callback_quarantined', {
      eventId: ev.id, checkoutRequestId: ev.checkoutRequestId, reason,
    }, { success: false });
  }
  return { status: 'quarantined', reason: reason.slice(0, 300), transactionId: tx?.id || null, businessId: tx?.businessId || null };
}

// GHL contact sync needs the payer's phone, which only the callback carries,
// so it runs here — once per payment (claimOnce), even if the status poll
// recorded the payment first. Failures are logged, never retried (as before).
async function syncGhlContact(tx, ev, cb) {
  if (!tx.ghlLocationId || !ev.phoneEnc) return;
  try {
    if (!(await payments.claimOnce(tx.id, 'ghlContactSyncedAt'))) return;
    const contactId = await ghl.findOrCreateContact({ phone: decrypt(ev.phoneEnc), locationId: tx.ghlLocationId });
    if (!contactId) return;
    await db.update('transactions', { id: tx.id }, { ghlContactId: contactId }, { returning: null });
    await ghl.updateContactPayment({
      contactId, amount: cb.amount, accountRef: tx.accountRef, receiptNumber: cb.receiptNumber,
      locationId: tx.ghlLocationId, method: 'mpesa',
    });
    await ghl.createContactNote({
      contactId,
      body: `M-Pesa payment received\nAmount: KES ${cb.amount}\nReceipt: ${cb.receiptNumber}\nReference: ${tx.accountRef}\nDate: ${new Date().toISOString()}`,
    });
    const workflowId = process.env.DARAJA_GHL_WORKFLOW_ID;
    if (workflowId) await ghl.triggerGHLWorkflow({ contactId, workflowId });
  } catch (e) {
    console.error(`[MpesaCallback] GHL contact sync failed for ${tx.id} (non-fatal): ${e.message}`);
  }
}

// Retries events that are due: failed earlier, or left `processing` by a
// worker that died (lease expired), or never picked up after the ack.
async function processDueCallbackEvents({ limit = 50 } = {}) {
  const rows = await db.query(
    `select id from mpesa_callback_events
      where (status in ('received', 'failed') and next_attempt_at <= now())
         or (status = 'processing' and locked_until < now())
      order by id limit $1`, [limit]);
  const stats = { due: rows.length, processed: 0, quarantined: 0, failed: 0, dead: 0, skipped: 0 };
  for (const { id } of rows) {
    const r = await processCallbackEvent(id);
    if (r.skipped) stats.skipped += 1;
    else stats[r.status] = (stats[r.status] || 0) + 1;
  }
  return stats;
}

module.exports = { storeCallback, processCallbackEvent, processDueCallbackEvents, MAX_ATTEMPTS, BACKOFF_SEC };
