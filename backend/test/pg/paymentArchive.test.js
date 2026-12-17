// Archiving failed payment attempts on PostgreSQL: the service, the merchant
// retry safeguards, late M-Pesa results, and the HTTP routes (sign-in stubbed).
// Safaricom is stubbed; nothing leaves the machine.
const h = require('./setup');
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

// Stub sign-in BEFORE the routes load (middleware/auth destructures it).
// Token "biz1" signs in as business biz1, "biz2" as biz2; anything else is refused.
const supabaseAuth = require('../../src/config/supabaseAuth');
supabaseAuth.authenticate = async (token) => {
  if (token === 'biz1' || token === 'biz2') return { uid: token, email: `${token}@example.test`, authUserId: `auth-${token}` };
  throw new supabaseAuth.AuthError('bad token', 401);
};

const { db, BIZ, calls, reset, makeInvoice, makeStk, getTx, getInvoice, setQueryAnswer } = h;
const { archivePayment, restorePayment, listArchived } = require('../../src/services/paymentArchive');
const { retryPayment } = require('../../src/services/paymentRetry');
const { recordStkFailure } = require('../../src/services/mpesaPayments');
const { storeCallback, processCallbackEvent } = require('../../src/services/mpesaCallbacks');
const { parseStkCallback } = require('../../src/lib/stkCallback');
const { runStkReconciler } = require('../../src/services/stkReconciler');
const { errorHandler } = require('../../src/middleware/errorHandler');

const OTHER = 'biz2';
const owner = { type: 'user', uid: BIZ, email: 'biz1@example.test' };

const app = express();
app.use(express.json());
app.use('/api/payments', require('../../src/routes/payments'));
app.use('/api/dashboard', require('../../src/routes/dashboard'));
app.use(errorHandler);
let server; let base;

async function call(method, path, { token = BIZ, body } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

async function seedOtherBusiness() {
  await db.insert('businesses', { id: OTHER, name: 'Other School', isActive: true, shortcode: '600000', accountType: 'paybill', accountNumber: 'X' }, { returning: null });
}

const auditRows = (event) => db.query('select * from audit_log where event = $1 order by id', [event]);

before(async () => {
  await reset();
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
beforeEach(async () => { await reset(); await seedOtherBusiness(); });
after(async () => { server.close(); await new Promise((r) => setTimeout(r, 100)); await db.pool.end(); });

// 1, 9. Archiving keeps everything and records who/when/why.
test('archive: hides a failed attempt without changing or deleting it, and is audited', async () => {
  await makeStk('ws_CO_A1', {
    status: 'failed', resultCode: 1032, resultDesc: 'Request cancelled by user', failureReason: 'cancelled', failureLabel: 'Cancelled by customer',
  });
  const before = await getTx('ws_CO_A1');

  const r = await archivePayment({ businessId: BIZ, id: 'ws_CO_A1', reason: '  Customer paid in cash ', actor: owner });
  assert.equal(r.alreadyArchived, false);
  const t = await getTx('ws_CO_A1');
  assert.ok(t.archivedAt instanceof Date);
  assert.equal(t.archivedBy, 'biz1@example.test');
  assert.equal(t.archiveReason, 'Customer paid in cash');
  for (const k of ['status', 'resultCode', 'resultDesc', 'failureReason', 'failureLabel', 'merchantRequestId', 'phone', 'phoneEnc', 'amount', 'receiptNumber']) {
    assert.deepEqual(t[k], before[k], `${k} changed`);
  }
  const a = await auditRows('payment.archived');
  assert.equal(a.length, 1);
  assert.equal(a[0].meta.reason, 'Customer paid in cash');

  // Twice is harmless (no second audit entry, original details kept).
  const again = await archivePayment({ businessId: BIZ, id: 'ws_CO_A1', reason: 'other', actor: owner });
  assert.equal(again.alreadyArchived, true);
  assert.equal((await getTx('ws_CO_A1')).archiveReason, 'Customer paid in cash');
  assert.equal((await auditRows('payment.archived')).length, 1);
});

// 6. Only failures can be archived.
test('archive is refused for successful, pending and duplicate payments', async () => {
  await makeStk('ws_CO_S', { status: 'success', receiptNumber: 'SKS1' });
  await makeStk('ws_CO_P');
  await makeStk('ws_CO_D', { status: 'duplicate' });
  await assert.rejects(archivePayment({ businessId: BIZ, id: 'ws_CO_S', actor: owner }), (e) => e.status === 409 && /Only failed/.test(e.message));
  await assert.rejects(archivePayment({ businessId: BIZ, id: 'ws_CO_P', actor: owner }), (e) => e.status === 409 && /still being checked/.test(e.message));
  await assert.rejects(archivePayment({ businessId: BIZ, id: 'ws_CO_D', actor: owner }), (e) => e.status === 409);
  for (const id of ['ws_CO_S', 'ws_CO_P', 'ws_CO_D']) assert.equal((await getTx(id)).archivedAt, null);
  assert.equal((await getTx('ws_CO_S')).receiptNumber, 'SKS1');
});

// 5. Another business can't see, archive or restore it.
test('cross-business: archive, restore and list never reach another business’s payments', async () => {
  await makeStk('ws_CO_X', { status: 'failed', failureReason: 'cancelled' });
  await assert.rejects(archivePayment({ businessId: OTHER, id: 'ws_CO_X', actor: {} }), (e) => e.status === 404);
  await archivePayment({ businessId: BIZ, id: 'ws_CO_X', actor: owner });
  await assert.rejects(restorePayment({ businessId: OTHER, id: 'ws_CO_X', actor: {} }), (e) => e.status === 404);
  assert.equal((await listArchived(OTHER, {})).total, 0);
  assert.equal((await listArchived(BIZ, {})).total, 1);
  assert.ok((await getTx('ws_CO_X')).archivedAt);
});

// 3. Restore puts it back with the same status; history stays in the audit log.
test('restore: clears the archive flag, keeps the status, and audits the old archive details', async () => {
  await makeStk('ws_CO_R', { status: 'timed_out', failureReason: 'timed_out' });
  await archivePayment({ businessId: BIZ, id: 'ws_CO_R', reason: 'Wrong number', actor: owner });
  await restorePayment({ businessId: BIZ, id: 'ws_CO_R', actor: owner });
  const t = await getTx('ws_CO_R');
  assert.equal(t.status, 'timed_out');
  assert.equal(t.archivedAt, null);
  assert.equal(t.archiveReason, null);
  const r = await auditRows('payment.restored');
  assert.equal(r.length, 1);
  assert.equal(r[0].meta.archiveReason, 'Wrong number');
  assert.equal(r[0].meta.archivedBy, 'biz1@example.test');
  await assert.rejects(restorePayment({ businessId: BIZ, id: 'ws_CO_R', actor: owner }), (e) => e.status === 409);
});

// 8. A late success wins over the archive flag, and the flag isn't erased.
test('late M-Pesa callback on an archived failure: recorded as paid, invoice credited, archive history kept', async () => {
  const inv = await makeInvoice();
  await makeStk('ws_CO_LATE', { invoiceId: inv.id, status: 'timed_out', failureReason: 'timed_out' });
  await archivePayment({ businessId: BIZ, id: 'ws_CO_LATE', reason: 'gave up', actor: owner });

  const cb = { Body: { stkCallback: {
    MerchantRequestID: 'mr_ws_CO_LATE', CheckoutRequestID: 'ws_CO_LATE', ResultCode: 0, ResultDesc: 'The service request is processed successfully.',
    CallbackMetadata: { Item: [{ Name: 'Amount', Value: 1000 }, { Name: 'MpesaReceiptNumber', Value: 'SKLATE1' }, { Name: 'PhoneNumber', Value: 254712345678 }] },
  } } };
  const { id } = await storeCallback({ body: cb, parsed: parseStkCallback(cb), ip: '196.201.214.200' });
  await processCallbackEvent(id);

  const t = await getTx('ws_CO_LATE');
  assert.equal(t.status, 'success');
  assert.equal(t.receiptNumber, 'SKLATE1');
  assert.ok(t.archivedAt, 'archive history kept');
  assert.equal(t.archiveReason, 'gave up');
  assert.equal((await getInvoice(inv.id)).amountPaid, 1000);
  // No longer an archived failure: gone from the Archived list, back in the active stats.
  assert.equal((await listArchived(BIZ, {})).total, 0);
  const stats = await call('GET', '/api/dashboard/stats');
  assert.equal(stats.json.totals.collected, 1000);
  assert.equal(stats.json.archived.failed, 0);
  // And it can't be archived again as a failure.
  await assert.rejects(archivePayment({ businessId: BIZ, id: 'ws_CO_LATE', actor: owner }), (e) => e.status === 409);
});

test('failure updates never touch the archive columns', async () => {
  await makeStk('ws_CO_F', { status: 'failed', failureReason: 'unknown' });
  await archivePayment({ businessId: BIZ, id: 'ws_CO_F', reason: 'r', actor: owner });
  await recordStkFailure({ txId: 'ws_CO_F', businessId: BIZ, resultCode: 1032, resultDesc: 'Request cancelled by user', source: 'callback' });
  const t = await getTx('ws_CO_F');
  assert.equal(t.failureReason, 'cancelled');
  assert.ok(t.archivedAt);
  assert.equal(t.archiveReason, 'r');
  // The pending-payment job never picks up archived rows (they aren't pending).
  const stats = await runStkReconciler();
  assert.equal(stats.scanned, 0);
});

// 7. Retry safeguards.
test('retry: refused while archived, allowed after restore, still only once', async () => {
  await makeStk('ws_CO_RT', { status: 'failed', failureReason: 'cancelled' });
  await archivePayment({ businessId: BIZ, id: 'ws_CO_RT', actor: owner });
  await assert.rejects(retryPayment({ businessId: BIZ, checkoutRequestId: 'ws_CO_RT', actor: owner }), /archived/);
  assert.equal(calls.pushes.length, 0);

  await restorePayment({ businessId: BIZ, id: 'ws_CO_RT', actor: owner });
  await retryPayment({ businessId: BIZ, checkoutRequestId: 'ws_CO_RT', actor: owner });
  assert.equal(calls.pushes.length, 1);
  await assert.rejects(retryPayment({ businessId: BIZ, checkoutRequestId: 'ws_CO_RT', actor: owner }), /already retried/);
  assert.equal(calls.pushes.length, 1);
});

test('retry of a timed-out payment asks M-Pesa first: paid → recorded, no new prompt', async () => {
  const inv = await makeInvoice();
  await makeStk('ws_CO_TO1', { invoiceId: inv.id, status: 'timed_out', failureReason: 'timed_out' });
  setQueryAnswer(() => ({ ResultCode: '0', ResultDesc: 'The service request is processed successfully.' }));
  await assert.rejects(retryPayment({ businessId: BIZ, checkoutRequestId: 'ws_CO_TO1', actor: owner }), (e) => e.status === 409 && /went through/.test(e.message));
  assert.equal(calls.pushes.length, 0);
  assert.equal((await getTx('ws_CO_TO1')).status, 'success');
  assert.equal((await getInvoice(inv.id)).amountPaid, 1000);
  // Never retried once confirmed successful.
  await assert.rejects(retryPayment({ businessId: BIZ, checkoutRequestId: 'ws_CO_TO1', actor: owner }), /didn’t fail|fully paid/);
  assert.equal(calls.pushes.length, 0);
});

test('retry of a timed-out payment: no answer from M-Pesa → refused; confirmed failure → new prompt', async () => {
  await makeStk('ws_CO_TO2', { status: 'timed_out', failureReason: 'timed_out' });
  setQueryAnswer(() => { throw new Error('query unavailable'); });
  await assert.rejects(retryPayment({ businessId: BIZ, checkoutRequestId: 'ws_CO_TO2', actor: owner }), /hasn’t confirmed/);
  setQueryAnswer(() => ({ errorCode: '500.001.1001', errorMessage: 'The transaction is being processed' }));
  await assert.rejects(retryPayment({ businessId: BIZ, checkoutRequestId: 'ws_CO_TO2', actor: owner }), /hasn’t confirmed/);
  assert.equal(calls.pushes.length, 0);
  assert.equal((await getTx('ws_CO_TO2')).status, 'timed_out');

  setQueryAnswer(() => ({ ResultCode: '1032', ResultDesc: 'Request cancelled by user' }));
  await retryPayment({ businessId: BIZ, checkoutRequestId: 'ws_CO_TO2', actor: owner });
  assert.equal(calls.pushes.length, 1);
  const t = await getTx('ws_CO_TO2');
  assert.equal(t.status, 'failed');
  assert.equal(t.failureReason, 'cancelled');
});

test('retry to a corrected number: new attempt to that number, original record unchanged', async () => {
  await makeStk('ws_CO_PH', { status: 'failed', failureReason: 'not_sent' });
  const before = await getTx('ws_CO_PH');
  await assert.rejects(retryPayment({ businessId: BIZ, checkoutRequestId: 'ws_CO_PH', phone: '12345', actor: owner }), (e) => e.status === 400);
  await retryPayment({ businessId: BIZ, checkoutRequestId: 'ws_CO_PH', phone: '0722 000 111', actor: owner });
  assert.equal(calls.pushes.length, 1);
  assert.equal(calls.pushes[0].phone, '254722000111');
  const after = await getTx('ws_CO_PH');
  assert.equal(after.phone, before.phone);
  assert.equal(after.phoneEnc, before.phoneEnc);
  const audit = await auditRows('payment.retried');
  assert.equal(audit[0].meta.newNumber, true);
  assert.ok(!JSON.stringify(audit[0]).includes('722000111'));
});

// 11. Search and filter.
test('archived list: newest archive first, search by receipt / phone / amount / id, filter by reason', async () => {
  await makeStk('ws_CO_L1', { status: 'failed', failureReason: 'cancelled', amount: 500, phone: '********1111' });
  await makeStk('ws_CO_L2', { status: 'failed', failureReason: 'insufficient_funds', amount: 750, phone: '********2222', receiptNumber: 'SKQ9' });
  await makeStk('ws_CO_L3', { status: 'timed_out', failureReason: 'timed_out', amount: 300, phone: '********3333' });
  await makeStk('ws_CO_L4', { status: 'failed', failureReason: 'cancelled', amount: 500, phone: '********4444' }); // not archived
  for (const id of ['ws_CO_L1', 'ws_CO_L2', 'ws_CO_L3']) await archivePayment({ businessId: BIZ, id, actor: owner });

  const all = await listArchived(BIZ, {});
  assert.equal(all.total, 3);
  assert.deepEqual(all.payments.map((p) => p.id), ['ws_CO_L3', 'ws_CO_L2', 'ws_CO_L1']);
  assert.equal(all.payments[0].phone, '•••• 3333');
  assert.ok(all.payments.every((p) => !('phoneEnc' in p)));

  const ids = async (q) => (await listArchived(BIZ, q)).payments.map((p) => p.id).sort();
  assert.deepEqual(await ids({ q: 'skq9' }), ['ws_CO_L2']);
  assert.deepEqual(await ids({ q: '3333' }), ['ws_CO_L3']);
  assert.deepEqual(await ids({ q: '500' }), ['ws_CO_L1']);
  assert.deepEqual(await ids({ q: 'CO_L1' }), ['ws_CO_L1']);
  assert.deepEqual(await ids({ q: '100%_' }), []); // wildcards are literal
  assert.deepEqual(await ids({ reason: 'cancelled' }), ['ws_CO_L1']);
  assert.deepEqual(await ids({ reason: 'timed_out' }), ['ws_CO_L3']);
  const page = await listArchived(BIZ, { limit: 2, offset: 2 });
  assert.equal(page.payments.length, 1);
  assert.equal(page.total, 3);
});

// 2, 4, 10. HTTP: sign-in required, ownership enforced, dashboard counts follow.
test('routes: sign-in required, ownership enforced, input validated, dashboard counts follow archive/restore', async () => {
  await makeStk('ws_CO_H1', { status: 'failed', failureReason: 'cancelled', amount: 400, createdAt: new Date(Date.now() - 60000) });
  await makeStk('ws_CO_H2', { status: 'success', amount: 1000, receiptNumber: 'SKH2' });

  assert.equal((await call('PATCH', '/api/payments/ws_CO_H1/archive', { token: null })).status, 401);
  assert.equal((await call('PATCH', '/api/payments/ws_CO_H1/archive', { token: 'forged' })).status, 401);
  assert.equal((await call('GET', '/api/payments/archived', { token: null })).status, 401);
  assert.equal((await call('PATCH', '/api/payments/ws_CO_H1/archive', { token: OTHER })).status, 404);
  assert.equal((await call('PATCH', '/api/payments/bad%20id!/archive')).status, 400);
  assert.equal((await call('PATCH', '/api/payments/ws_CO_H1/archive', { body: { reason: 'x'.repeat(201) } })).status, 400);
  assert.equal((await call('PATCH', '/api/payments/ws_CO_H2/archive')).status, 409);
  assert.equal((await call('GET', '/api/payments/archived?limit=1000')).status, 400);

  let s = (await call('GET', '/api/dashboard/stats')).json;
  assert.deepEqual(s.outcomes, { success: 1, pending: 0, failed: 1 });
  assert.equal(s.attention.length, 1);
  assert.equal(s.attention[0].archivable, true);

  const a = await call('PATCH', '/api/payments/ws_CO_H1/archive', { body: { reason: 'Not needed' } });
  assert.equal(a.status, 200);
  assert.equal(a.json.payment.archiveReason, 'Not needed');
  s = (await call('GET', '/api/dashboard/stats')).json;
  assert.deepEqual(s.outcomes, { success: 1, pending: 0, failed: 0 });
  assert.equal(s.attention.length, 0);
  assert.equal(s.archived.failed, 1);
  assert.equal(s.totals.collected, 1000);

  const list = await call('GET', '/api/payments/archived?q=CO_H1');
  assert.equal(list.json.total, 1);
  assert.equal((await call('GET', '/api/payments/archived', { token: OTHER })).json.total, 0);
  assert.equal((await call('PATCH', '/api/payments/ws_CO_H1/restore', { token: OTHER })).status, 404);

  assert.equal((await call('PATCH', '/api/payments/ws_CO_H1/restore')).status, 200);
  s = (await call('GET', '/api/dashboard/stats')).json;
  assert.deepEqual(s.outcomes, { success: 1, pending: 0, failed: 1 });
  assert.equal(s.archived.failed, 0);
  assert.equal((await getTx('ws_CO_H2')).receiptNumber, 'SKH2');
});
