const { test } = require('node:test');
const assert = require('node:assert/strict');
const { missingVars } = require('../../src/config/daraja');

const base = { DARAJA_CONSUMER_KEY: 'k', DARAJA_CONSUMER_SECRET: 's', DARAJA_CALLBACK_URL: 'https://x/cb' };

test('production needs the callback token but not the sandbox shortcode/passkey', () => {
  assert.deepEqual(missingVars({ ...base, DARAJA_ENV: 'production' }), ['MPESA_CALLBACK_TOKEN']);
  assert.deepEqual(missingVars({ ...base, DARAJA_ENV: 'production', MPESA_CALLBACK_TOKEN: 't' }), []);
});

test('sandbox needs the fallback shortcode/passkey', () => {
  assert.deepEqual(missingVars({ ...base }), ['DARAJA_SHORTCODE', 'DARAJA_PASSKEY']);
  assert.deepEqual(missingVars({ ...base, DARAJA_SHORTCODE: '174379', DARAJA_PASSKEY: 'p' }), []);
});

test('production still refuses to start without Daraja keys', () => {
  assert.deepEqual(missingVars({ DARAJA_ENV: 'production', MPESA_CALLBACK_TOKEN: 't' }),
    ['DARAJA_CONSUMER_KEY', 'DARAJA_CONSUMER_SECRET', 'DARAJA_CALLBACK_URL']);
});
