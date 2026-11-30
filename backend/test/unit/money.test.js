const { test } = require('node:test');
const assert = require('node:assert/strict');
const { applyPayment, paymentRules, checkPaymentAmount, receiptDocId, round2 } = require('../../src/lib/money');

test('applyPayment: full payment marks invoice paid', () => {
  assert.deepEqual(applyPayment({ amountDue: 1000, amountPaid: 0 }, 1000),
    { amountPaid: 1000, fullyPaid: true, status: 'paid', balance: 0 });
});

test('applyPayment: partial payment leaves a balance', () => {
  assert.deepEqual(applyPayment({ amountDue: 1000, amountPaid: 200 }, 300),
    { amountPaid: 500, fullyPaid: false, status: 'partial', balance: 500 });
});

test('applyPayment: overpayment is recorded and balance never goes negative', () => {
  const r = applyPayment({ amountDue: 1000, amountPaid: 900 }, 500);
  assert.equal(r.amountPaid, 1400);
  assert.equal(r.status, 'paid');
  assert.equal(r.balance, 0);
});

test('applyPayment: string amounts from provider payloads are handled', () => {
  assert.equal(applyPayment({ amountDue: '10', amountPaid: '0' }, '10').status, 'paid');
});

test('applyPayment: no floating-point drift', () => {
  const r = applyPayment({ amountDue: 0.3, amountPaid: 0.1 }, 0.2);
  assert.equal(r.amountPaid, 0.3);
  assert.equal(r.status, 'paid');
});

test('applyPayment: rejects zero, negative and non-numeric amounts', () => {
  for (const bad of [0, -5, NaN, 'abc', undefined, null, Infinity]) {
    assert.throws(() => applyPayment({ amountDue: 100, amountPaid: 0 }, bad), /Invalid payment amount/);
  }
});

test('round2 rounds to cents', () => {
  assert.equal(round2(1.005 + 0.0001), 1.01);
  assert.equal(round2(10), 10);
});

test('paymentRules: full payment required unless partial allowed', () => {
  const inv = { amountDue: 1000, amountPaid: 0, status: 'sent' };
  assert.deepEqual(paymentRules(inv, {}), { balance: 1000, partialAllowed: false, minimum: 1000, payable: true });
  assert.equal(paymentRules(inv, { allowPartialPayments: true }).minimum, 1);
  assert.equal(paymentRules({ ...inv, partialPaymentAllowed: true, minimumPayment: 300 }, {}).minimum, 300);
});

test('paymentRules: paid and cancelled invoices are not payable', () => {
  assert.equal(paymentRules({ amountDue: 100, amountPaid: 100, status: 'paid' }).payable, false);
  assert.equal(paymentRules({ amountDue: 100, amountPaid: 0, status: 'cancelled' }).payable, false);
});

test('checkPaymentAmount', () => {
  const inv = { amountDue: 1000, amountPaid: 400, status: 'partial' };
  assert.equal(checkPaymentAmount(inv, {}, 600), null);
  assert.match(checkPaymentAmount(inv, {}, 700), /more than the balance/);
  assert.match(checkPaymentAmount(inv, {}, 100), /must be paid in full/);
  assert.equal(checkPaymentAmount(inv, { allowPartialPayments: true }, 100), null);
  assert.match(checkPaymentAmount({ ...inv, partialPaymentAllowed: true, minimumPayment: 200 }, {}, 100), /Minimum payment/);
  assert.match(checkPaymentAmount({ ...inv, status: 'paid' }, {}, 1), /already fully paid/);
  assert.match(checkPaymentAmount({ ...inv, status: 'cancelled' }, {}, 1), /cancelled/);
});

test('receiptDocId: valid Firestore ids, rejects empty/reserved', () => {
  assert.equal(receiptDocId('UJ72098R9E'), 'UJ72098R9E');
  assert.equal(receiptDocId('PSP-a/b c'), 'PSP-a_b_c');
  for (const bad of ['', '   ', null, undefined, '.', '..', '__x__']) {
    assert.throws(() => receiptDocId(bad), /Invalid receipt number/);
  }
});
