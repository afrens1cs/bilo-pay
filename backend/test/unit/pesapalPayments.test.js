const { test } = require('node:test');
const assert = require('node:assert/strict');

process.env.DATABASE_URL ||= 'postgres://unused/unused'; // db.js needs it set; these tests never query
const { pesapalOutcome, businessIdFromMerchantRef, maskPhone } = require('../../src/services/pesapalPayments');

test('Pesapal status maps to a final outcome only when there is one', () => {
  assert.equal(pesapalOutcome({ payment_status_description: 'Completed', status_code: 1 }), 'success');
  assert.equal(pesapalOutcome({ payment_status_description: 'FAILED', status_code: 2 }), 'failed');
  assert.equal(pesapalOutcome({ payment_status_description: 'Reversed', status_code: 3 }), 'reversed');
  assert.equal(pesapalOutcome({ status_code: 1 }), 'success'); // code alone is enough
  assert.equal(pesapalOutcome({ payment_status_description: 'INVALID', status_code: 0 }), null);
  assert.equal(pesapalOutcome({}), null);
  assert.equal(pesapalOutcome(), null);
});

test('generic merchant references carry the business id, even one with dashes', () => {
  assert.equal(businessIdFromMerchantRef('gen-7kpGKx6In5aY1KlSLnbVX99Fxok1-1765050000000'), '7kpGKx6In5aY1KlSLnbVX99Fxok1');
  assert.equal(businessIdFromMerchantRef('gen-test-business-001-1765050000000'), 'test-business-001');
  assert.equal(businessIdFromMerchantRef('inv-INV123-1765050000000'), null);
  assert.equal(businessIdFromMerchantRef(''), null);
  assert.equal(businessIdFromMerchantRef(undefined), null);
});

test('phones are stored masked to the last 4 digits', () => {
  assert.equal(maskPhone('0712 345 678'), '********5678');
  assert.equal(maskPhone('+254712345678'), '********5678');
  assert.equal(maskPhone(''), null);
  assert.equal(maskPhone(null), null);
});
