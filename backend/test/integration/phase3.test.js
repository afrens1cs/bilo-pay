// Phase 3 against the Firestore emulator: refunds never exceed the payment
// (even when two are recorded at once), retried requests don't double-record,
// and the report reads the right range and matches the hero-card rule.
const { test, before, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

if (!process.env.FIRESTORE_EMULATOR_HOST) {
  throw new Error('Integration tests must run against the Firestore emulator (FIRESTORE_EMULATOR_HOST unset)');
}

const { db } = require('../../src/config/firebase');
const { createRefund, setRefundStatus } = require('../../src/services/refunds');
const { getReport } = require('../../src/services/reports');

async function clearFirestore() {
  const project = process.env.GCLOUD_PROJECT || 'demo-bilohub';
  const res = await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${project}/databases/(default)/documents`, { method: 'DELETE' });
  assert.ok(res.ok, `failed to clear emulator: ${res.status}`);
}

const BIZ = 'biz1';
const tx = (id) => db.collection('users').doc(BIZ).collection('transactions').doc(id);

before(clearFirestore);
beforeEach(async () => {
  await clearFirestore();
  await db.collection('users').doc(BIZ).set({ isActive: true, name: 'Dance Centre' });
  await db.collection('invoices').doc('inv1').set({ businessId: BIZ, invoiceNumber: 'BH-2026-0001', amountDue: 5000, amountPaid: 5000, status: 'paid', createdAt: new Date('2026-11-20T07:00:00Z') });
  await tx('ws_A').set({ status: 'success', amount: 5000, invoiceId: 'inv1', receiptNumber: 'SKA1', source: 'stk_push', createdAt: new Date('2026-11-20T08:00:00Z') });
  await tx('ws_B').set({ status: 'failed', amount: 900, source: 'stk_push', createdAt: new Date('2026-11-21T08:00:00Z') });
  await tx('SKC').set({ status: 'success', amount: 1200, source: 'c2b', createdAt: new Date('2026-11-22T08:00:00Z') });
  await tx('SKA1').set({ status: 'duplicate', amount: 5000, source: 'c2b', createdAt: new Date('2026-11-20T08:00:03Z') });
  await tx('old').set({ status: 'success', amount: 777, source: 'c2b', createdAt: new Date('2026-10-01T08:00:00Z') });
});

test('two refunds at once can never exceed the payment', async () => {
  const results = await Promise.allSettled([
    createRefund({ businessId: BIZ, paymentId: 'ws_A', input: { amount: 3000, reason: 'overpaid' }, idempotencyKey: 'req-aaaa-1' }),
    createRefund({ businessId: BIZ, paymentId: 'ws_A', input: { amount: 3000, reason: 'overpaid' }, idempotencyKey: 'req-bbbb-2' }),
  ]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.match(results.find((r) => r.status === 'rejected').reason.message, /at most KES 2,000/);
  assert.equal((await tx('ws_A').get()).data().refundedAmount, 3000);
  assert.equal((await db.collection('invoices').doc('inv1').get()).data().refundedAmount, 3000);
});

test('a retried refund request records it once', async () => {
  const a = await createRefund({ businessId: BIZ, paymentId: 'ws_A', input: { amount: 1000, reason: 'duplicate' }, idempotencyKey: 'req-same-1' });
  const b = await createRefund({ businessId: BIZ, paymentId: 'ws_A', input: { amount: 1000, reason: 'duplicate' }, idempotencyKey: 'req-same-1' });
  assert.equal(a.id, b.id);
  assert.equal(b.duplicate, true);
  assert.equal((await db.collection('users').doc(BIZ).collection('refunds').get()).size, 1);
  assert.equal((await tx('ws_A').get()).data().refundedAmount, 1000);
});

test('pending -> completed -> cancelled keeps payment and invoice totals right', async () => {
  const r = await createRefund({ businessId: BIZ, paymentId: 'ws_A', input: { amount: 2000, reason: 'overpaid', status: 'pending' }, idempotencyKey: 'req-pend-1' });
  assert.equal((await db.collection('invoices').doc('inv1').get()).data().refundedAmount, undefined); // pending: not on the receipt yet
  await setRefundStatus({ businessId: BIZ, refundId: r.id, status: 'completed' });
  assert.equal((await db.collection('invoices').doc('inv1').get()).data().refundedAmount, 2000);
  await setRefundStatus({ businessId: BIZ, refundId: r.id, status: 'cancelled' });
  assert.equal((await db.collection('invoices').doc('inv1').get()).data().refundedAmount, 0);
  assert.equal((await tx('ws_A').get()).data().refundedAmount, 0);
  await assert.rejects(setRefundStatus({ businessId: BIZ, refundId: r.id, status: 'completed' }), /cancelled/);
});

test('failed payments can’t be refunded', async () => {
  await assert.rejects(createRefund({ businessId: BIZ, paymentId: 'ws_B', input: { amount: 100, reason: 'overpaid' }, idempotencyKey: 'req-fail-1' }), /successful/);
});

test('report: range, matched vs unmatched, duplicates excluded, refunds and invoices', async () => {
  await createRefund({ businessId: BIZ, paymentId: 'SKC', input: { amount: 200, reason: 'overpaid' }, idempotencyKey: 'req-rep-01' });
  const r = await getReport(BIZ, { from: '2026-11-01', to: '2026-11-30' });
  const s = r.summary;
  assert.deepEqual(s.collected, { count: 2, amount: 6200 }); // 'old' is outside the range; duplicate excluded
  assert.deepEqual(s.matched, { count: 1, amount: 5000 });
  assert.deepEqual(s.unmatched, { count: 1, amount: 1200 });
  assert.deepEqual(s.failed, { count: 1, amount: 900 });
  assert.equal(s.invoiced.count, 1);
  assert.equal(r.payments.find((p) => p.id === 'ws_A').invoiceNumber, 'BH-2026-0001');
  assert.equal(r.payments.find((p) => p.id === 'SKC').refunded, 200);
  // Refunds are reported in the period they were recorded (today).
  const today = require('../../src/lib/dates').nairobiYmd();
  const t = await getReport(BIZ, { from: today, to: today });
  assert.equal(t.summary.refunded.amount, 200);
});
