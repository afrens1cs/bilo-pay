const { test } = require('node:test');
const assert = require('node:assert/strict');

process.env.DATABASE_URL ||= 'postgres://unused/unused'; // db.js needs it set; these tests never query
const { fromMinor, maskPhone } = require('../../src/services/stripePayments');

test('Stripe minor units become whole units', () => {
  assert.equal(fromMinor(50000, 'kes'), 500);
  assert.equal(fromMinor(50000, 'KES'), 500);
  assert.equal(fromMinor(1999, 'usd'), 19.99);
  assert.equal(fromMinor(1, 'usd'), 0.01);
});

test('zero-decimal currencies are not divided', () => {
  assert.equal(fromMinor(5000, 'ugx'), 5000);
  assert.equal(fromMinor(1200, 'JPY'), 1200);
});

test('bad amounts become 0, not NaN', () => {
  assert.equal(fromMinor(undefined, 'kes'), 0);
  assert.equal(fromMinor('abc', 'kes'), 0);
});

test('phones are stored masked to the last 4 digits', () => {
  assert.equal(maskPhone('+254712345678'), '********5678');
  assert.equal(maskPhone(''), null);
  assert.equal(maskPhone(undefined), null);
});
