const { test } = require('node:test');
const assert = require('node:assert/strict');
const { pesapalConfigured, cardPaymentsAllowed } = require('../../src/lib/paymentMethods');

const KEYS = { PESAPAL_CONSUMER_KEY: 'k', PESAPAL_CONSUMER_SECRET: 's' };

test('pesapalConfigured: needs both keys', () => {
  assert.equal(pesapalConfigured({}), false);
  assert.equal(pesapalConfigured({ PESAPAL_CONSUMER_KEY: 'k' }), false);
  assert.equal(pesapalConfigured({ ...KEYS }), true); // dev: sandbox keys fine
});

test('pesapalConfigured: production refuses sandbox keys', () => {
  assert.equal(pesapalConfigured({ ...KEYS, APP_ENV: 'production' }), false);
  assert.equal(pesapalConfigured({ ...KEYS, APP_ENV: 'production', PESAPAL_ENV: 'sandbox' }), false);
  assert.equal(pesapalConfigured({ ...KEYS, DARAJA_ENV: 'production' }), false);
  assert.equal(pesapalConfigured({ ...KEYS, APP_ENV: 'production', PESAPAL_ENV: 'production' }), true);
});

test('cardPaymentsAllowed: off unless the school switched it on', () => {
  assert.equal(cardPaymentsAllowed({}, KEYS), false);
  assert.equal(cardPaymentsAllowed({ cardPaymentsEnabled: 'true' }, KEYS), false);
  assert.equal(cardPaymentsAllowed({ cardPaymentsEnabled: true }, KEYS), true);
  assert.equal(cardPaymentsAllowed({ cardPaymentsEnabled: true }, {}), false);
  assert.equal(cardPaymentsAllowed(null, KEYS), false);
});
