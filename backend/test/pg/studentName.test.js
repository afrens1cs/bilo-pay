// The student a payment is for: asked on the payment link, stored on the
// payment, carried through retries and onto the receipt.
const h = require('./setup');
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const { db, BIZ, calls, reset, makeStk, getTx } = h;
const { insertTransaction } = require('../../src/lib/studentName');
const { retryPayment } = require('../../src/services/paymentRetry');
const { recordStkSuccess } = require('../../src/services/mpesaPayments');
const { toArchivedView } = require('../../src/services/paymentArchive');

const app = express();
app.use(express.json());
app.use('/api/payment', require('../../src/routes/payment'));
app.use('/api/invoices', require('../../src/routes/invoices'));
let server; let base;

async function post(path, body) {
  const res = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null) };
}
const get = async (path) => (await fetch(`${base}${path}`)).json();

// The live setup: a Paybill paid to the student's name (no fixed account number).
const studentPaybill = () => db.query('update businesses set account_number = null where id = $1', [BIZ]);
const pay = (extra = {}) => post('/api/payment/initiate', {
  businessId: BIZ, amount: 500, description: 'Payment', customerPhone: '0712345678', ...extra,
});

before(async () => {
  await reset();
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
beforeEach(reset);
after(async () => { server.close(); await new Promise((r) => setTimeout(r, 100)); await db.pool.end(); });

test('payment link config says when the student name is required', async () => {
  assert.equal((await get(`/api/payment/config/${BIZ}`)).studentNameRequired, false); // has account number DCK
  await studentPaybill();
  assert.equal((await get(`/api/payment/config/${BIZ}`)).studentNameRequired, true);
});

test('student-name Paybill: a link payment without a name is refused before any prompt', async () => {
  await studentPaybill();
  const r = await pay({ studentName: '   ' });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /student’s full name/);
  const p = await pay({ studentName: 'Amani Mwangi' });
  assert.equal(p.status, 400);
  assert.match(p.json.error, /parent’s full name/);
  assert.equal(calls.pushes.length, 0);
});

test('the typed name is cleaned, sent with the prompt and stored on the payment', async () => {
  await studentPaybill();
  const r = await pay({ studentName: '  Amani   Wanjiru\nMwangi <b> ', customerName: ' Jane  Mwangi ' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(calls.pushes.length, 1);
  assert.equal(calls.pushes[0].studentName, 'Amani Wanjiru Mwangi b');
  assert.equal(calls.pushes[0].customerName, 'Jane Mwangi');
  const tx = await getTx(r.json.checkoutRequestId);
  assert.equal(tx.studentName, 'Amani Wanjiru Mwangi b');
  assert.equal(tx.customerName, 'Jane Mwangi');
});

test('name optional when the Paybill has a fixed account number; invoice payments never need it', async () => {
  assert.equal((await pay()).status, 200);
  await studentPaybill();
  const inv = await h.makeInvoice({ students: db.json([{ studentName: 'Baraka Otieno' }]) });
  assert.equal((await pay({ invoiceId: inv.id, amount: 1000 })).status, 200);
  assert.equal(calls.pushes.length, 2);
});

test('an over-long name is rejected', async () => {
  const r = await pay({ studentName: 'x'.repeat(121) });
  assert.equal(r.status, 400);
});

test('merchant retry keeps the student and parent', async () => {
  await makeStk('ws_CO_ST1', { status: 'failed', failureReason: 'cancelled', studentName: 'Amani Mwangi', customerName: 'Jane Mwangi' });
  await retryPayment({ businessId: BIZ, checkoutRequestId: 'ws_CO_ST1', actor: { type: 'user', uid: BIZ } });
  assert.equal(calls.pushes[0].studentName, 'Amani Mwangi');
  assert.equal(calls.pushes[0].customerName, 'Jane Mwangi');
});

test('receipt for a link payment names the student; archived view includes it', async () => {
  const txData = await makeStk('ws_CO_ST2', { studentName: 'Amani Mwangi', customerEmail: 'payer@example.test' });
  await recordStkSuccess({ businessId: BIZ, txData, receiptNumber: 'ULH3D70I8P', amount: 1000, source: 'callback' });
  const mail = calls.emails.find((e) => e.kind === 'payment');
  assert.ok(mail, 'receipt sent');
  assert.equal(mail.studentName, 'Amani Mwangi');
  assert.equal(toArchivedView(await getTx('ws_CO_ST2')).studentName, 'Amani Mwangi');
});

test('insertTransaction saves the row without the name if the column is missing', async () => {
  const rows = [];
  const fake = {
    insert: async (table, row) => {
      if ('studentName' in row) { const e = new Error('column "student_name" of relation "transactions" does not exist'); e.code = '42703'; throw e; }
      rows.push(row);
    },
  };
  await insertTransaction(fake, { id: 'x', studentName: 'A' });
  assert.deepEqual(rows, [{ id: 'x' }]);
  const other = { insert: async () => { const e = new Error('boom'); e.code = '23505'; throw e; } };
  await assert.rejects(insertTransaction(other, { id: 'y', studentName: 'A' }), /boom/);
});

test('printable receipt names parent and student, lists payments and the balance', async () => {
  await studentPaybill();
  const inv = await h.makeInvoice({
    parentName: 'Jane Mwangi', students: db.json([{ studentName: 'Amani Wanjiru Mwangi' }]),
    lineItems: db.json([{ description: 'Tuition', amount: 1000 }]), amountPaid: 400, status: 'partial', receiptNumber: 'ULH3D70I8P',
  });
  await db.insert('invoice_payments', { invoiceId: inv.id, id: 'stk_1', receiptNumber: 'ULH3D70I8P', amount: 400, method: 'mpesa', amountPaidAfter: 400, statusAfter: 'partial' }, { returning: null });
  await makeStk('ws_CO_RC1', { invoiceId: inv.id, status: 'success', accountRef: 'Amani Wanjir' });
  const html = await (await fetch(`${base}/api/invoices/${inv.id}/receipt`)).text();
  for (const want of ['Jane Mwangi', 'Amani Wanjiru Mwangi', 'Parent / guardian', 'Student(s)', 'Balance due', 'KES 600', 'Payments received', 'Paybill 174379 · Acc. Amani Wanjir', '••••5678']) {
    assert.ok(html.includes(want), `receipt page shows ${want}`);
  }
});
