// Emulator tests for the school-notification outbox (services/webhookOutbox.js).
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Run via npm run test:integration');

const { db } = require('../../src/config/firebase');
const { markInvoicePaid } = require('../../src/services/invoices');
const outbox = require('../../src/services/webhookOutbox');

async function clearFirestore() {
  const project = process.env.GCLOUD_PROJECT || 'demo-bilohub';
  await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${project}/databases/(default)/documents`, { method: 'DELETE' });
}
beforeEach(clearFirestore);

async function invoice(id, fields = {}) {
  await db.collection('invoices').doc(id).set({
    invoiceNumber: `BH-${id}`, businessId: 'dck', amountDue: 1000, amountPaid: 0, status: 'sent',
    parentName: 'P', parentEmail: 'p@example.com', ...fields,
  });
}
const entries = async () => (await db.collection(outbox.OUTBOX).get()).docs;

// The immediate attempt runs in the background; wait for it to finish so it
// can't write into the next test.
async function settled(id) {
  for (let i = 0; i < 50; i++) {
    const s = await outbox.outboxRef(id).get();
    if (s.exists && s.data().status !== 'pending') return s.data();
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`outbox ${id} never settled`);
}

async function seed(id, fields = {}) {
  await outbox.outboxRef(id).set({
    provider: 'acuemevo', businessId: 'dck', event: 'invoice.paid',
    payload: { invoiceNumber: 'BH-x', receiptNumber: 'R' }, status: 'pending', attempts: 0, nextAttemptAt: 0, ...fields,
  });
}

test('payment on an Acuemevo invoice writes one outbox entry with the payment, none for duplicates', async () => {
  await invoice('i1', { acuemevoRef: 'ACU-9' });
  await markInvoicePaid({ invoiceId: 'i1', amountPaid: 400, receiptNumber: 'RC1', method: 'mpesa' });
  await markInvoicePaid({ invoiceId: 'i1', amountPaid: 400, receiptNumber: 'RC1', method: 'mpesa' }); // duplicate callback

  const docs = await entries();
  assert.equal(docs.length, 1);
  assert.equal(docs[0].id, 'inv_i1_RC1');
  const e = docs[0].data();
  assert.equal(e.event, 'invoice.partial');
  assert.equal(e.businessId, 'dck');
  assert.equal(e.payload.acuemevoRef, 'ACU-9');
  assert.equal(e.payload.amountPaid, 400);
  assert.equal(e.payload.balance, 600);
  // No callback URL saved in the emulator → the immediate attempt marks it skipped.
  assert.equal((await settled('inv_i1_RC1')).status, 'skipped');
});

test('no outbox entry for invoices the school system did not create', async () => {
  await invoice('i2');
  await markInvoicePaid({ invoiceId: 'i2', amountPaid: 1000, receiptNumber: 'RC2' });
  assert.equal((await entries()).length, 0);
});

test('successful delivery uses the outbox id as the delivery id', async () => {
  await seed('w1');
  const calls = [];
  const st = await outbox.attemptDelivery('w1', { deliverFn: async (...a) => { calls.push(a); return { ok: true, status: 200 }; } });
  assert.equal(st, 'delivered');
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'dck');
  assert.equal(calls[0][1], 'invoice.paid');
  assert.deepEqual(calls[0][3], { deliveryId: 'w1' });
  const e = (await outbox.outboxRef('w1').get()).data();
  assert.equal(e.status, 'delivered');
  assert.equal(e.attempts, 1);
});

test('failure schedules a retry with backoff; the cron only retries when due', async () => {
  await seed('w2');
  const fail = async () => ({ ok: false, status: 503 });
  const t0 = Date.now();
  assert.equal(await outbox.attemptDelivery('w2', { now: t0, deliverFn: fail }), 'pending');
  let e = (await outbox.outboxRef('w2').get()).data();
  assert.equal(e.attempts, 1);
  assert.equal(e.lastError, 'HTTP 503');
  assert.ok(e.nextAttemptAt >= t0 + 60000 - 1000 && e.nextAttemptAt <= Date.now() + 60000);

  let n = 0;
  const ok = async () => { n += 1; return { ok: true, status: 200 }; };
  assert.deepEqual(await outbox.processWebhookOutbox({ now: Date.now(), deliverFn: ok }), { attempted: 0 });
  assert.deepEqual(await outbox.processWebhookOutbox({ now: Date.now() + 61000, deliverFn: ok }), { attempted: 1 });
  assert.equal(n, 1);
  e = (await outbox.outboxRef('w2').get()).data();
  assert.equal(e.status, 'delivered');
  assert.equal(e.attempts, 2);
});

test('gives up after the last retry; requeue makes it pending again', async () => {
  await seed('w3', { attempts: outbox.RETRY_MINUTES.length });
  assert.equal(await outbox.attemptDelivery('w3', { deliverFn: async () => ({ ok: false, error: 'ECONNREFUSED' }) }), 'failed');
  assert.equal((await outbox.outboxRef('w3').get()).data().status, 'failed');

  assert.deepEqual(await outbox.requeueFailed({ businessId: 'dck' }), ['w3']);
  const e = (await outbox.outboxRef('w3').get()).data();
  assert.equal(e.status, 'pending');
  assert.equal(e.attempts, 0);
  assert.deepEqual(await outbox.requeueFailed({ id: 'w3' }), []); // not failed any more
});

test('concurrent attempts send only once', async () => {
  await seed('w4');
  let n = 0;
  const slow = async () => { n += 1; await new Promise((r) => setTimeout(r, 200)); return { ok: true, status: 200 }; };
  const results = await Promise.all([
    outbox.attemptDelivery('w4', { deliverFn: slow }),
    outbox.attemptDelivery('w4', { deliverFn: slow }),
    outbox.attemptDelivery('w4', { deliverFn: slow }),
  ]);
  assert.equal(n, 1);
  assert.deepEqual(results.filter(Boolean), ['delivered']);
});

test('a thrown error counts as a failed attempt, not a crash', async () => {
  await seed('w5');
  assert.equal(await outbox.attemptDelivery('w5', { deliverFn: async () => { throw new Error('boom'); } }), 'pending');
  assert.equal((await outbox.outboxRef('w5').get()).data().lastError, 'boom');
});

test('listUndelivered shows only this school\'s failed and retrying notifications, newest first', async () => {
  const { Timestamp } = require('firebase-admin/firestore');
  const at = (min) => Timestamp.fromMillis(Date.now() - min * 60000);
  await seed('l1', { status: 'failed', attempts: 11, createdAt: at(60) });
  await seed('l2', { status: 'pending', attempts: 2, createdAt: at(5) });
  await seed('l3', { status: 'pending', attempts: 0, createdAt: at(1) });          // not tried yet: hide
  await seed('l4', { status: 'delivered', attempts: 1, createdAt: at(1) });
  await seed('l5', { status: 'failed', attempts: 11, businessId: 'other', createdAt: at(1) });
  const ids = (await outbox.listUndelivered('dck')).map((w) => w.id);
  assert.deepEqual(ids, ['l2', 'l1']);
});

test('resendNow delivers a failed notification at once, only for its own school', async () => {
  await seed('r1', { status: 'failed', attempts: 11, nextAttemptAt: 0 });
  let n = 0;
  const ok = async () => { n += 1; return { ok: true, status: 200 }; };
  assert.equal(await outbox.resendNow('r1', 'other', { deliverFn: ok }), null);   // another school
  assert.equal(n, 0);
  assert.equal(await outbox.resendNow('r1', 'dck', { deliverFn: ok }), 'delivered');
  assert.equal(n, 1);
  assert.equal(await outbox.resendNow('r1', 'dck', { deliverFn: ok }), null);     // already delivered
  assert.equal(await outbox.resendNow('nope', 'dck', { deliverFn: ok }), null);
});

test('resendNow skips the wait on a retrying notification, but not one being sent right now', async () => {
  await seed('r2', { status: 'pending', attempts: 3, nextAttemptAt: Date.now() + 3600e3 });
  const fail = async () => ({ ok: false, status: 502 });
  assert.equal(await outbox.resendNow('r2', 'dck', { deliverFn: fail }), 'pending');
  assert.equal((await outbox.outboxRef('r2').get()).data().attempts, 4);         // counts as a retry

  await seed('r3', { status: 'pending', attempts: 1, leasedUntil: Date.now() + 60000 });
  assert.equal(await outbox.resendNow('r3', 'dck', { deliverFn: fail }), 'busy');
});
