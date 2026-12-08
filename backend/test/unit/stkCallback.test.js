const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseStkCallback, redactPayload, payloadHash } = require('../../src/lib/stkCallback');

const success = (over = {}, items) => ({
  Body: { stkCallback: {
    MerchantRequestID: '29115-34620561-1', CheckoutRequestID: 'ws_CO_191220191020363925',
    ResultCode: 0, ResultDesc: 'The service request is processed successfully.',
    CallbackMetadata: { Item: items || [
      { Name: 'Amount', Value: 1 }, { Name: 'MpesaReceiptNumber', Value: 'NLJ7RT61SV' },
      { Name: 'TransactionDate', Value: 20191219102115 }, { Name: 'PhoneNumber', Value: 254708374149 },
    ] },
    ...over,
  } },
});

test('parses a Daraja success callback', () => {
  const r = parseStkCallback(success());
  assert.equal(r.ok, true);
  assert.deepEqual(r.callback, {
    checkoutRequestId: 'ws_CO_191220191020363925', merchantRequestId: '29115-34620561-1',
    resultCode: 0, resultDesc: 'The service request is processed successfully.',
    amount: 1, receiptNumber: 'NLJ7RT61SV', phone: '254708374149', transactionDate: '20191219102115',
  });
});

test('parses a failure callback (no metadata needed); numeric-string ResultCode accepted', () => {
  const r = parseStkCallback({ Body: { stkCallback: { MerchantRequestID: 'm-1', CheckoutRequestID: 'ws_CO_1', ResultCode: '1032', ResultDesc: 'Request cancelled by user' } } });
  assert.equal(r.ok, true);
  assert.equal(r.callback.resultCode, 1032);
  assert.equal(r.callback.receiptNumber, null);
});

test('rejects non-objects and wrong envelopes', () => {
  for (const body of [null, undefined, 'x', 42, [], [1], {}, { Body: {} }, { Body: { stkCallback: [] } }, { Body: [] }]) {
    assert.equal(parseStkCallback(body).ok, false, JSON.stringify(body));
  }
});

test('rejects missing or invalid identifiers', () => {
  const bad = [
    { CheckoutRequestID: undefined }, { CheckoutRequestID: '' }, { CheckoutRequestID: { $ne: null } },
    { CheckoutRequestID: 123 }, { CheckoutRequestID: "ws_CO_1' or 1=1--" }, { CheckoutRequestID: 'a'.repeat(101) },
    { MerchantRequestID: undefined }, { MerchantRequestID: '' }, { MerchantRequestID: ['x'] },
  ];
  for (const over of bad) {
    const r = parseStkCallback(success(over));
    assert.equal(r.ok, false, JSON.stringify(over));
    assert.match(r.error, /CheckoutRequestID|MerchantRequestID/);
  }
});

test('rejects missing or invalid ResultCode / ResultDesc', () => {
  for (const over of [{ ResultCode: undefined }, { ResultCode: null }, { ResultCode: 1.5 }, { ResultCode: 'abc' }, { ResultCode: true }, { ResultDesc: 5 }]) {
    assert.equal(parseStkCallback(success(over)).ok, false, JSON.stringify(over));
  }
});

test('a success needs a positive Amount and a receipt number', () => {
  const noMeta = success({ CallbackMetadata: undefined });
  assert.match(parseStkCallback(noMeta).error, /CallbackMetadata/);
  assert.match(parseStkCallback(success({}, [{ Name: 'MpesaReceiptNumber', Value: 'NLJ7RT61SV' }])).error, /Amount/);
  assert.match(parseStkCallback(success({}, [{ Name: 'Amount', Value: 0 }, { Name: 'MpesaReceiptNumber', Value: 'NLJ7RT61SV' }])).error, /Amount/);
  assert.match(parseStkCallback(success({}, [{ Name: 'Amount', Value: 1 }])).error, /MpesaReceiptNumber/);
  assert.match(parseStkCallback(success({}, [{ Name: 'Amount', Value: 1 }, { Name: 'MpesaReceiptNumber', Value: '<script>' }])).error, /MpesaReceiptNumber/);
});

test('redaction removes the payer phone and leaves the rest; hash is stable', () => {
  const body = success();
  const red = redactPayload(body);
  const phone = red.Body.stkCallback.CallbackMetadata.Item.find((i) => i.Name === 'PhoneNumber');
  assert.equal(phone.Value, '[redacted]');
  assert.equal(body.Body.stkCallback.CallbackMetadata.Item[3].Value, 254708374149, 'original untouched');
  assert.equal(payloadHash(redactPayload(success())), payloadHash(red));
  assert.notEqual(payloadHash(redactPayload(success({ ResultDesc: 'other' }))), payloadHash(red));
});
