// POST /api/mpesa/callback end to end on PostgreSQL: the real route, token
// check, body parser and error handler on a local HTTP server; Safaricom,
// email, QuickBooks and GHL stubbed (see ./setup.js).
const h = require('./setup');
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const { db, BIZ, calls, reset, makeInvoice, makeStk, getTx, getInvoice, ledger, setQueryAnswer, TOKEN } = h;
const payments = require('../../src/services/mpesaPayments');
const { storeCallback, processCallbackEvent, processDueCallbackEvents, MAX_ATTEMPTS } = require('../../src/services/mpesaCallbacks');
const { parseStkCallback } = require('../../src/lib/stkCallback');
const { runStkReconciler, MAX_ATTEMPTS: QUERY_ATTEMPTS } = require('../../src/services/stkReconciler');
const { errorHandler } = require('../../src/middleware/errorHandler');

// Same middleware order as server.js for this route.
const app = express();
app.set('trust proxy', true);
app.use(express.json());
app.use('/api/mpesa', require('../../src/routes/mpesa'));
app.use(errorHandler);
let server; let base;

before(async () => {
  await reset();
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}/api/mpesa/callback`;
});
beforeEach(reset);
after(async () => { server.close(); await new Promise((r) => setTimeout(r, 100)); await db.pool.end(); });

// --- helpers -----------------------------------------------------------------
function successBody(id, { mrid = `mr_${id}`, amount = 1000, receipt = 'SKA1B2C3D4', desc = 'The service request is processed successfully.' } = {}) {
  return { Body: { stkCallback: {
    MerchantRequestID: mrid, CheckoutRequestID: id, ResultCode: 0, ResultDesc: desc,
    CallbackMetadata: { Item: [
      { Name: 'Amount', Value: amount }, { Name: 'MpesaReceiptNumber', Value: receipt },
      { Name: 'TransactionDate', Value: 20261207203000 }, { Name: 'PhoneNumber', Value: 254712345678 },
    ] },
  } } };
}
function failureBody(id, { mrid = `mr_${id}`, code = 1032, desc = 'Request cancelled by user' } = {}) {
  return { Body: { stkCallback: { MerchantRequestID: mrid, CheckoutRequestID: id, ResultCode: code, ResultDesc: desc } } };
}

async function post(body, { token = TOKEN, raw = null, contentType = 'application/json' } = {}) {
  const url = token === null ? base : `${base}?token=${encodeURIComponent(token)}`;
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': contentType }, body: raw ?? JSON.stringify(body) });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, text };
}

const events = (id) => db.query('select * from mpesa_callback_events where checkout_request_id is not distinct from $1 order by id', [id]);
const allEvents = () => db.query('select * from mpesa_callback_events order by id');
const auditCount = async (event) => (await db.query('select id from audit_log where event = $1', [event])).length;

// Processing runs after the HTTP answer; wait until nothing is in flight.
async function settle(ms = 5000) {
  const until = Date.now() + ms;
  for (;;) {
    const busy = await db.query(`select id from mpesa_callback_events where status in ('received', 'processing')`);
    if (!busy.length) return;
    if (Date.now() > until) throw new Error(`events still in flight: ${busy.map((e) => e.id)}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
const makeDue = () => db.query(`update mpesa_callback_events set next_attempt_at = now() - interval '1 second' where status = 'failed'`);

// --- E. valid callback --------------------------------------------------------
test('valid success callback with matching CheckoutRequestID + MerchantRequestID is recorded once, after storing', async () => {
  const inv = await makeInvoice();
  await makeStk('ws_CO_OK', { invoiceId: inv.id });

  const r = await post(successBody('ws_CO_OK'));
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ResultCode: 0, ResultDesc: 'Accepted' });
  await settle();

  const [ev] = await events('ws_CO_OK');
  assert.equal(ev.status, 'processed');
  assert.equal(ev.outcome, 'recorded_success');
  assert.equal(ev.transactionId, 'ws_CO_OK');
  assert.equal(ev.attempts, 1);
  // The payer phone is not stored in clear.
  assert.ok(!JSON.stringify(ev.payload).includes('254712345678'));
  assert.ok(ev.phoneEnc && !ev.phoneEnc.includes('254712345678'));

  const t = await getTx('ws_CO_OK');
  assert.equal(t.status, 'success');
  assert.equal(t.receiptNumber, 'SKA1B2C3D4');
  assert.equal(t.confirmedBy, 'callback');
  assert.equal((await getInvoice(inv.id)).amountPaid, 1000);
  assert.equal((await ledger(inv.id)).length, 1);
  assert.equal(calls.emails.length, 1);
  assert.equal(calls.qb.length, 1);
  assert.equal(await auditCount('payment_success'), 1);
});

test('failure callback records the reason', async () => {
  await makeStk('ws_CO_FAIL');
  assert.equal((await post(failureBody('ws_CO_FAIL'))).status, 200);
  await settle();
  const t = await getTx('ws_CO_FAIL');
  assert.equal(t.status, 'failed');
  assert.equal(t.failureReason, 'cancelled');
  assert.equal((await events('ws_CO_FAIL'))[0].outcome, 'recorded_failure');
});

// --- C. duplicates and concurrency -------------------------------------------------
test('the same success delivered twice: one event, one payment, one receipt email', async () => {
  const inv = await makeInvoice();
  await makeStk('ws_CO_DUP', { invoiceId: inv.id });
  assert.equal((await post(successBody('ws_CO_DUP'))).status, 200);
  await settle();
  const again = await post(successBody('ws_CO_DUP'));
  assert.equal(again.status, 200);
  assert.deepEqual(again.json, { ResultCode: 0, ResultDesc: 'Accepted' });
  await settle();

  assert.equal((await events('ws_CO_DUP')).length, 1, 'identical deliveries are one stored event');
  assert.equal((await getInvoice(inv.id)).amountPaid, 1000);
  assert.equal((await ledger(inv.id)).length, 1);
  assert.equal(calls.emails.length, 1);
  assert.equal(await auditCount('payment_success'), 1);
});

test('10 concurrent success callbacks (identical and varied) for one payment: credited exactly once', async () => {
  const inv = await makeInvoice();
  await makeStk('ws_CO_RACE', { invoiceId: inv.id });
  const bodies = [
    ...Array(5).fill(successBody('ws_CO_RACE')),
    ...[1, 2, 3, 4, 5].map((n) => successBody('ws_CO_RACE', { desc: `processed (${n})` })), // distinct payloads, same payment
  ];
  const res = await Promise.all(bodies.map((b) => post(b)));
  assert.ok(res.every((r) => r.status === 200), JSON.stringify(res.map((r) => r.status)));
  await settle();

  const evs = await events('ws_CO_RACE');
  assert.equal(evs.length, 6, '1 identical group + 5 distinct');
  assert.ok(evs.every((e) => e.status === 'processed'));
  assert.equal(evs.filter((e) => e.outcome === 'recorded_success').length, 1);
  assert.equal(evs.filter((e) => e.outcome === 'already_recorded').length, 5);

  const t = await getTx('ws_CO_RACE');
  assert.equal(t.status, 'success');
  assert.equal(t.paidAmount, 1000);
  assert.equal((await getInvoice(inv.id)).amountPaid, 1000);
  assert.equal((await ledger(inv.id)).length, 1);
  assert.equal((await db.query('select * from mpesa_receipts where receipt_number = $1', ['SKA1B2C3D4'])).length, 1);
  assert.equal(calls.emails.length, 1, 'one receipt email');
  assert.equal(calls.qb.length, 1, 'one QuickBooks sync');
  assert.equal(await auditCount('payment_success'), 1);
});

test('duplicate failure callbacks (concurrent): failed once, one audit entry', async () => {
  await makeStk('ws_CO_FF');
  const res = await Promise.all([
    post(failureBody('ws_CO_FF')), post(failureBody('ws_CO_FF')),
    post(failureBody('ws_CO_FF', { desc: 'Request cancelled by user.' })),
  ]);
  assert.ok(res.every((r) => r.status === 200));
  await settle();
  const evs = await events('ws_CO_FF');
  assert.equal(evs.length, 2);
  assert.equal(evs.filter((e) => e.outcome === 'recorded_failure').length, 1);
  assert.equal(evs.filter((e) => e.outcome === 'no_change').length, 1);
  assert.equal((await getTx('ws_CO_FF')).status, 'failed');
  assert.equal(await auditCount('payment_failed'), 1);
});

test('a failure callback after a success never overrides it', async () => {
  await makeStk('ws_CO_SF');
  await post(successBody('ws_CO_SF'));
  await settle();
  await post(failureBody('ws_CO_SF', { code: 1037, desc: 'DS timeout user cannot be reached' }));
  await settle();
  assert.equal((await getTx('ws_CO_SF')).status, 'success');
  assert.equal((await events('ws_CO_SF'))[1].outcome, 'no_change');
});

test('one event processed by two workers at once: only one gets the lease', async () => {
  await makeStk('ws_CO_LEASE');
  const parsed = parseStkCallback(successBody('ws_CO_LEASE'));
  const { id } = await storeCallback({ body: successBody('ws_CO_LEASE'), parsed });
  const [a, b] = await Promise.all([processCallbackEvent(id), processCallbackEvent(id)]);
  assert.equal([a, b].filter((r) => r.skipped).length, 1);
  assert.equal([a, b].filter((r) => r.outcome === 'recorded_success').length, 1);
  assert.equal(calls.emails.length, 0, 'no email address on this attempt');
  assert.equal(await auditCount('payment_success'), 1);
});

// --- B. identity validation -----------------------------------------------------
test('MerchantRequestID mismatch: quarantined, payment untouched', async () => {
  const inv = await makeInvoice();
  await makeStk('ws_CO_MM', { invoiceId: inv.id });
  assert.equal((await post(successBody('ws_CO_MM', { mrid: 'someone-elses-request' }))).status, 200);
  await settle();
  const [ev] = await events('ws_CO_MM');
  assert.equal(ev.status, 'quarantined');
  assert.equal(ev.statusReason, 'merchant_request_mismatch');
  const t = await getTx('ws_CO_MM');
  assert.equal(t.status, 'pending');
  assert.equal(t.receiptNumber, null);
  assert.equal((await getInvoice(inv.id)).amountPaid, 0);
  assert.equal((await ledger(inv.id)).length, 0);
  assert.equal(calls.emails.length, 0);
  assert.equal(await auditCount('mpesa_callback_quarantined'), 1);
});

test('unknown CheckoutRequestID: quarantined, nothing else changes', async () => {
  await makeStk('ws_CO_REAL');
  await post(successBody('ws_CO_NOT_OURS'));
  await settle();
  const [ev] = await events('ws_CO_NOT_OURS');
  assert.equal(ev.status, 'quarantined');
  assert.equal(ev.statusReason, 'unknown_checkout_request');
  assert.equal(ev.transactionId, null);
  assert.equal((await getTx('ws_CO_REAL')).status, 'pending');
  assert.equal((await db.query(`select * from transactions where status <> 'pending'`)).length, 0);
});

test('a callback aimed at a non-STK transaction (C2B row id) is quarantined', async () => {
  await db.insert('transactions', { id: 'SKC2B00001', businessId: BIZ, status: 'success', source: 'c2b', amount: 500, merchantRequestId: 'mr_x' }, { returning: null });
  await post(failureBody('SKC2B00001', { mrid: 'mr_x' }));
  await settle();
  assert.equal((await events('SKC2B00001'))[0].statusReason, 'not_an_stk_transaction');
  assert.equal((await getTx('SKC2B00001')).status, 'success');
});

test('amount different from the STK request: quarantined, not credited', async () => {
  const inv = await makeInvoice();
  await makeStk('ws_CO_AMT', { invoiceId: inv.id });
  await post(successBody('ws_CO_AMT', { amount: 1 }));
  await settle();
  const [ev] = await events('ws_CO_AMT');
  assert.equal(ev.status, 'quarantined');
  assert.match(ev.statusReason, /^amount_mismatch/);
  assert.equal((await getTx('ws_CO_AMT')).status, 'pending');
  assert.equal((await getInvoice(inv.id)).amountPaid, 0);
});

// --- A. durability and retries ----------------------------------------------------
test('not acknowledged when it cannot be stored: 503, nothing applied', async () => {
  await makeStk('ws_CO_NOSTORE');
  await db.query('alter table mpesa_callback_events rename to mpesa_callback_events_off');
  let r;
  try { r = await post(successBody('ws_CO_NOSTORE')); } finally {
    await db.query('alter table mpesa_callback_events_off rename to mpesa_callback_events');
  }
  assert.equal(r.status, 503);
  assert.notEqual(r.json?.ResultCode, 0);
  assert.equal((await getTx('ws_CO_NOSTORE')).status, 'pending');
});

test('processing fails after the ack: the stored event is retried and the payment recovered', async () => {
  const inv = await makeInvoice();
  await makeStk('ws_CO_RETRY', { invoiceId: inv.id });
  const real = payments.recordStkSuccess;
  payments.recordStkSuccess = async () => { throw new Error('Connection terminated unexpectedly'); };
  try {
    assert.equal((await post(successBody('ws_CO_RETRY'))).status, 200);
    await settle();
  } finally { payments.recordStkSuccess = real; }

  let [ev] = await events('ws_CO_RETRY');
  assert.equal(ev.status, 'failed');
  assert.equal(ev.attempts, 1);
  assert.match(ev.lastError, /Connection terminated/);
  assert.ok(new Date(ev.nextAttemptAt) > new Date(), 'backs off');
  assert.equal((await getTx('ws_CO_RETRY')).status, 'pending');

  assert.equal((await processDueCallbackEvents()).due, 0, 'not due yet');
  await makeDue();
  const stats = await processDueCallbackEvents();
  assert.equal(stats.processed, 1);
  [ev] = await events('ws_CO_RETRY');
  assert.equal(ev.status, 'processed');
  assert.equal(ev.attempts, 2);
  assert.equal(ev.lastError, null);
  assert.equal((await getTx('ws_CO_RETRY')).status, 'success');
  assert.equal((await getInvoice(inv.id)).amountPaid, 1000);
  assert.equal(calls.emails.length, 1);
});

test('sandbox 404.001.01: status query can never answer, the stored callback still recovers the payment', async () => {
  const inv = await makeInvoice();
  await makeStk('ws_CO_404', { invoiceId: inv.id, createdAt: new Date(Date.now() - 40 * 60 * 1000), queryAttempts: QUERY_ATTEMPTS });
  setQueryAnswer(() => { throw new Error('STK status query failed'); }); // HTTP 404 code 404.001.01

  const real = payments.recordStkSuccess;
  payments.recordStkSuccess = async () => { throw new Error('database blip'); };
  try { await post(successBody('ws_CO_404')); await settle(); } finally { payments.recordStkSuccess = real; }

  await runStkReconciler();                       // gives up on the query path
  assert.equal((await getTx('ws_CO_404')).status, 'timed_out');

  await makeDue();
  await processDueCallbackEvents();               // the stored callback wins
  const t = await getTx('ws_CO_404');
  assert.equal(t.status, 'success');
  assert.equal(t.confirmedBy, 'callback');
  assert.equal((await getInvoice(inv.id)).amountPaid, 1000);
});

test('a worker that died mid-processing: the expired lease is picked up again', async () => {
  await makeStk('ws_CO_DIED');
  const { id } = await storeCallback({ body: successBody('ws_CO_DIED'), parsed: parseStkCallback(successBody('ws_CO_DIED')) });
  await db.query(`update mpesa_callback_events set status = 'processing', attempts = 1, locked_until = now() - interval '1 second' where id = $1`, [id]);
  const stats = await processDueCallbackEvents();
  assert.equal(stats.processed, 1);
  assert.equal((await getTx('ws_CO_DIED')).status, 'success');
});

test('gives up after MAX_ATTEMPTS and marks the event dead (logged for reconciliation)', async () => {
  await makeStk('ws_CO_DEAD');
  const { id } = await storeCallback({ body: successBody('ws_CO_DEAD'), parsed: parseStkCallback(successBody('ws_CO_DEAD')) });
  await db.query('update mpesa_callback_events set attempts = $2 where id = $1', [id, MAX_ATTEMPTS - 1]);
  const real = payments.recordStkSuccess;
  payments.recordStkSuccess = async () => { throw new Error('still broken'); };
  try { assert.equal((await processCallbackEvent(id)).status, 'dead'); } finally { payments.recordStkSuccess = real; }
  await makeDue();
  assert.equal((await processDueCallbackEvents()).due, 0, 'dead events are not retried automatically');
  assert.equal((await getTx('ws_CO_DEAD')).status, 'pending');
});

// --- D. input validation and authentication ------------------------------------------
test('invalid token / no token: 403 and nothing stored', async () => {
  await makeStk('ws_CO_TOK');
  assert.equal((await post(successBody('ws_CO_TOK'), { token: null })).status, 403);
  assert.equal((await post(successBody('ws_CO_TOK'), { token: 'wrong' })).status, 403);
  assert.equal((await post(successBody('ws_CO_TOK'), { token: TOKEN.replace(/.$/, 'X') })).status, 403);
  assert.equal((await allEvents()).length, 0);
  assert.equal((await getTx('ws_CO_TOK')).status, 'pending');
});

test('malformed JSON: 400 (with or without a token), nothing stored', async () => {
  for (const raw of ['{"Body":', '{not json}', 'null', '"just a string"']) {
    const r = await post(null, { raw });
    assert.equal(r.status, 400, raw);
    assert.equal(r.json?.success, false);
  }
  assert.equal((await post(null, { raw: '{"Body":', token: null })).status, 400);
  assert.equal((await allEvents()).length, 0);
});

test('oversized body: 413, nothing stored', async () => {
  const r = await post(null, { raw: JSON.stringify({ pad: 'a'.repeat(200 * 1024) }) });
  assert.equal(r.status, 413);
  assert.equal((await allEvents()).length, 0);
});

test('missing / invalid identifiers and wrong shapes: 400, kept as rejected, never applied', async () => {
  await makeStk('ws_CO_SHAPE');
  const cases = [
    {},
    [1, 2],
    { Body: { stkCallback: { MerchantRequestID: 'mr_ws_CO_SHAPE', ResultCode: 0 } } },                     // no CheckoutRequestID
    { Body: { stkCallback: { CheckoutRequestID: 'ws_CO_SHAPE', ResultCode: 1032 } } },                     // no MerchantRequestID
    { Body: { stkCallback: { CheckoutRequestID: { $ne: null }, MerchantRequestID: 'x', ResultCode: 0 } } }, // injection try
    { Body: { stkCallback: { CheckoutRequestID: 'ws_CO_SHAPE', MerchantRequestID: 'mr_ws_CO_SHAPE' } } },  // no ResultCode
    (() => { const b = successBody('ws_CO_SHAPE'); b.Body.stkCallback.CallbackMetadata.Item.splice(1, 1); return b; })(), // success, no receipt
  ];
  for (const body of cases) {
    const r = await post(body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.notEqual(r.json?.ResultCode, 0);
  }
  assert.equal((await post(null, { raw: 'hello', contentType: 'text/plain' })).status, 400);

  const evs = await allEvents();
  assert.ok(evs.length >= cases.length - 1);
  assert.ok(evs.every((e) => e.status === 'rejected'));
  assert.equal((await getTx('ws_CO_SHAPE')).status, 'pending');

  // The backend is still up and a valid callback still works.
  assert.equal((await post(successBody('ws_CO_SHAPE'))).status, 200);
  await settle();
  assert.equal((await getTx('ws_CO_SHAPE')).status, 'success');
});
