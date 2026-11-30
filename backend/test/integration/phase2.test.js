// Phase 2 against the Firestore emulator (npm run test:integration):
// reminders never sent twice, opt-outs respected, CSV import and recurring
// runs idempotent, customer totals kept in step. Email/SMS/QuickBooks are
// stubbed; nothing leaves the machine.
const { test, before, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

if (!process.env.FIRESTORE_EMULATOR_HOST) {
  throw new Error('Integration tests must run against the Firestore emulator (FIRESTORE_EMULATOR_HOST unset)');
}

const { db } = require('../../src/config/firebase');
const email = require('../../src/services/email');
const sms = require('../../src/services/sms');
const pdf = require('../../src/services/pdf');
const qb = require('../../src/services/qbSync');

// Stub providers BEFORE loading modules that destructure them.
let sent = [];
email.sendReminderEmail = async (a) => { sent.push({ ch: 'email', inv: a.invoice.invoiceNumber, unsub: a.unsubscribeUrl }); };
email.sendInvoiceEmail = async (a) => { sent.push({ ch: 'invoice-email', inv: a.invoice.invoiceNumber }); };
sms.sendSms = async (a) => { sent.push({ ch: 'sms', kind: a.kind, msg: a.message }); return { provider: 'test' }; };
pdf.generateInvoicePdf = async () => null;
qb.syncQB = async () => {};

const { runDailyReminders, remindNow } = require('../../src/services/reminders');
const { commitImport } = require('../../src/services/csvImport');
const { createSchedule, runRecurring, updateSchedule } = require('../../src/services/recurring');
const { createInvoice, markInvoicePaid } = require('../../src/services/invoices');
const { recomputeCustomer, customerRef } = require('../../src/services/customers');
const { makeToken, readToken, setOptOut } = require('../../src/services/optOut');

async function clearFirestore() {
  const project = process.env.GCLOUD_PROJECT || 'demo-bilohub';
  const res = await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${project}/databases/(default)/documents`, { method: 'DELETE' });
  assert.ok(res.ok, `failed to clear emulator: ${res.status}`);
}

const BIZ = 'biz1';
const RULES = [
  { id: 'due', name: 'On the due date', enabled: true, when: 'on', days: 0, channels: { email: true, sms: true } },
  { id: 'legacy', name: 'Old rule', enabled: true, when: 'after', days: 3 }, // pre-SMS shape
];
const NOW = new Date('2026-12-01T06:00:00Z'); // 09:00 Nairobi
const flush = () => new Promise((r) => setTimeout(r, 50));

async function newInvoice(fields = {}) {
  return createInvoice({ businessId: BIZ, payload: {
    parentName: 'Jane Mwangi', parentEmail: 'jane@example.com', parentPhone: '254712345678',
    lineItems: [{ description: 'Fees', amount: 10000 }], totalAmount: 10000, amountDue: 10000,
    dueDate: '2026-12-01', ...fields,
  } });
}

before(clearFirestore);
beforeEach(async () => {
  await clearFirestore();
  sent = [];
  await db.collection('users').doc(BIZ).set({ isActive: true, name: 'Dance Centre', reminders: RULES });
});

test('scheduled reminders: email + SMS once, even when the job runs twice at once', async () => {
  const inv = await newInvoice();
  await flush();
  await Promise.all([runDailyReminders({ now: NOW }), runDailyReminders({ now: NOW })]);
  await runDailyReminders({ now: NOW });
  assert.deepEqual(sent.map((s) => s.ch).sort(), ['email', 'sms']);
  assert.match(sent.find((s) => s.ch === 'email').unsub, /\/api\/unsubscribe\?t=/);
  const log = await db.collection('invoices').doc(inv.id).collection('reminders').get();
  assert.deepEqual(log.docs.map((d) => `${d.id}:${d.data().status}`).sort(), ['due_email:sent', 'due_sms:sent']);
});

test('legacy rules stay email-only and respect the old remindersSent map', async () => {
  const inv = await newInvoice({ dueDate: '2026-11-28' });
  await db.collection('invoices').doc(inv.id).update({ 'remindersSent.legacy': new Date() });
  await runDailyReminders({ now: NOW });
  assert.equal(sent.length, 0);
});

test('opted-out customers are skipped and the skip is recorded', async () => {
  const inv = await newInvoice();
  await recomputeCustomer(BIZ, inv.customerId);
  const t = readToken(makeToken({ businessId: BIZ, customerId: inv.customerId, channel: 'email' }));
  await setOptOut({ ...t, optedOut: true, source: 'customer_link' });
  await runDailyReminders({ now: NOW });
  assert.deepEqual(sent.map((s) => s.ch), ['sms']);
  const r = (await db.collection('invoices').doc(inv.id).collection('reminders').doc('due_email').get()).data();
  assert.equal(r.status, 'skipped');
  assert.equal(r.reason, 'opted_out');
});

test('Remind now: once per channel per day', async () => {
  const inv = await newInvoice({ dueDate: '2026-11-20' });
  await remindNow({ businessId: BIZ, invoiceId: inv.id, channel: 'sms', now: NOW });
  await assert.rejects(remindNow({ businessId: BIZ, invoiceId: inv.id, channel: 'sms', now: NOW }), /Already reminded by SMS today/);
  await remindNow({ businessId: BIZ, invoiceId: inv.id, channel: 'email', now: NOW });
  await assert.rejects(remindNow({ businessId: 'other', invoiceId: inv.id, channel: 'sms', now: NOW }), /not found/);
  assert.deepEqual(sent.map((s) => s.ch), ['sms', 'email']);
});

test('CSV commit twice with the same import id creates each invoice once', async () => {
  const csv = 'name,email,description,amount,invoice\nJane,jane@example.com,Tuition,12000,A\nJane,jane@example.com,Bus,3000,A\nOtieno,o@example.com,Tuition,9000,\nBad,,Tuition,1,';
  const biz = { id: BIZ, name: 'Dance Centre' };
  const a = await commitImport({ biz, businessId: BIZ, importId: 'import-0001', csv, send: { email: false } });
  const b = await commitImport({ biz, businessId: BIZ, importId: 'import-0001', csv, send: { email: false } });
  assert.deepEqual([a.created, a.skipped, a.invalid], [2, 0, 1]);
  assert.deepEqual([b.created, b.skipped], [0, 2]);
  const invs = await db.collection('invoices').where('importId', '==', 'import-0001').get();
  assert.equal(invs.size, 2);
  assert.deepEqual(invs.docs.map((d) => d.data().amountDue).sort(), [15000, 9000].sort());
  await assert.rejects(commitImport({ biz, businessId: BIZ, importId: 'import-0001', csv: csv + '\nNew,n@x.co,T,5' }), /different file/);
});

test('recurring: two runs at once issue one invoice and advance once', async () => {
  const s = await createSchedule({ businessId: BIZ, input: {
    template: { customerName: 'Jane', customerEmail: 'jane@example.com', lineItems: [{ description: 'Monthly fee', amount: 4000 }] },
    interval: { unit: 'month', every: 1 }, startDate: '2026-12-01', endDate: '2027-01-15', dueInDays: 5,
  } });
  await Promise.all([runRecurring({ now: NOW }), runRecurring({ now: NOW })]);
  let invs = await db.collection('invoices').where('recurringId', '==', s.id).get();
  assert.equal(invs.size, 1);
  assert.equal(invs.docs[0].data().dueDate, '2026-12-06');
  assert.equal(invs.docs[0].data().issueDate, '2026-12-01');
  let sch = (await db.collection('users').doc(BIZ).collection('recurring').doc(s.id).get()).data();
  assert.equal(sch.nextRunDate, '2027-01-01');
  assert.equal(sch.runCount, 1);

  // Next month: second invoice, then the schedule ends (Feb 1 is after the end date).
  await runRecurring({ now: new Date('2027-01-01T06:00:00Z') });
  invs = await db.collection('invoices').where('recurringId', '==', s.id).get();
  assert.equal(invs.size, 2);
  sch = (await db.collection('users').doc(BIZ).collection('recurring').doc(s.id).get()).data();
  assert.equal(sch.status, 'ended');
  assert.equal(sch.active, false);
});

test('recurring: paused then resumed skips the missed months', async () => {
  const s = await createSchedule({ businessId: BIZ, input: {
    template: { customerName: 'Jane', customerEmail: 'jane@example.com', lineItems: [{ description: 'Fee', amount: 4000 }] },
    interval: { unit: 'month', every: 1 }, startDate: '2026-12-01',
  } });
  await updateSchedule({ businessId: BIZ, id: s.id, input: { active: false } });
  const r = await updateSchedule({ businessId: BIZ, id: s.id, input: { active: true }, today: '2027-03-10' });
  assert.equal(r.nextRunDate, '2027-04-01');
});

test('customer totals follow invoices and payments', async () => {
  const a = await newInvoice();
  const b = await newInvoice({ lineItems: [{ description: 'Bus', amount: 3000 }], amountDue: 3000, totalAmount: 3000, partialPaymentAllowed: true });
  await markInvoicePaid({ invoiceId: b.id, amountPaid: 1000, receiptNumber: 'SKL9', method: 'mpesa' });
  await recomputeCustomer(BIZ, a.customerId);
  await recomputeCustomer(BIZ, a.customerId); // twice: same answer
  const c = (await customerRef(BIZ, a.customerId).get()).data();
  assert.equal(a.customerId, b.customerId);
  assert.equal(c.invoiceCount, 2);
  assert.equal(c.totalInvoiced, 13000);
  assert.equal(c.totalPaid, 1000);
  assert.equal(c.outstanding, 12000);
  assert.equal(c.name, 'Jane Mwangi');
});
