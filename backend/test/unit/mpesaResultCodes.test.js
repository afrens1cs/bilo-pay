const { test } = require('node:test');
const assert = require('node:assert/strict');
const { getFailureReason, reasonForKey, interpretQuery, REASONS } = require('../../src/lib/mpesaResultCodes');

test('common codes map to plain reasons', () => {
  assert.equal(getFailureReason(1032).key, 'cancelled');
  assert.equal(getFailureReason('1032').key, 'cancelled');
  assert.equal(getFailureReason(1).key, 'insufficient_funds');
  assert.equal(getFailureReason(2001).key, 'wrong_pin');
  assert.equal(getFailureReason(1037).key, 'no_response');
  assert.equal(getFailureReason(1019).key, 'expired');
  assert.equal(getFailureReason(1001).key, 'busy');
  assert.equal(getFailureReason(9999).key, 'not_sent');
});

test('unknown codes fall back to the description, then to "unknown"', () => {
  assert.equal(getFailureReason(4242, 'Request cancelled by user').key, 'cancelled');
  assert.equal(getFailureReason(null, 'DS timeout user cannot be reached').key, 'no_response');
  assert.equal(getFailureReason(4242, 'Something odd').key, 'unknown');
  assert.equal(getFailureReason(undefined).key, 'unknown');
});

test('customer messages never contain raw codes', () => {
  for (const [key, r] of Object.entries(REASONS)) {
    assert.ok(!/\d{3,}/.test(r.customer), `${key} customer text has a code`);
    assert.ok(r.label && r.customer);
  }
});

test('limit failures are not retryable; others are', () => {
  assert.equal(getFailureReason(1050).retryable, false);
  assert.equal(getFailureReason(1032).retryable, true);
  assert.equal(reasonForKey('nope').key, 'unknown');
  assert.equal(reasonForKey('timed_out').key, 'timed_out');
});

test('a till/store number mismatch points at the settings, not at the payer', () => {
  const desc = 'Failed. The Agent number and Store number entered do not match.';
  const r = getFailureReason(2002, desc);
  assert.equal(r.key, 'till_mismatch');
  assert.equal(r.retryable, false);
  assert.match(r.label, /store number/i);
  assert.match(r.customer, /contact the business/i);
  assert.equal(getFailureReason(null, desc).key, 'till_mismatch');
  assert.equal(reasonForKey('till_mismatch').retryable, false);
});

test('interpretQuery: success, failure, still processing, no code', () => {
  assert.equal(interpretQuery({ ResultCode: '0' }).outcome, 'success');
  assert.deepEqual(interpretQuery({ ResultCode: '1032', ResultDesc: 'Request cancelled by user' }),
    { outcome: 'failed', resultCode: 1032, resultDesc: 'Request cancelled by user' });
  assert.equal(interpretQuery({ ResultCode: '1', ResultDesc: 'The transaction is being processed' }).outcome, 'pending');
  assert.equal(interpretQuery({ errorCode: '500.001.1001', errorMessage: 'The transaction is being processed' }).outcome, 'pending');
  assert.equal(interpretQuery({}).outcome, 'pending');
});
