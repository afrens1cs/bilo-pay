const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const {
  verifySafaricomCallback, withCallbackToken, isSafaricomIP, getClientIP,
} = require('../../src/middleware/mpesaSecurity');

const ENV_KEYS = ['DARAJA_ENV', 'MPESA_CALLBACK_TOKEN', 'MPESA_IP_CHECK'];
let saved;
beforeEach(() => { saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]])); ENV_KEYS.forEach((k) => delete process.env[k]); });
afterEach(() => { ENV_KEYS.forEach((k) => (saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]))); });

// Runs the middleware; resolves to 'next' or the HTTP status it sent.
function run({ query = {}, headers = {}, remote = '10.0.0.1' } = {}) {
  return new Promise((resolve) => {
    const req = { query, headers, socket: { remoteAddress: remote } };
    const res = { status: (code) => ({ json: () => resolve(code) }) };
    verifySafaricomCallback(req, res, () => resolve('next'));
  });
}

const SAF_IP = '196.201.214.200';

test('isSafaricomIP: documented ranges in, everything else out', () => {
  for (const ip of ['196.201.214.200', '196.201.212.127', '196.201.213.44', '::ffff:196.201.214.96']) {
    assert.equal(isSafaricomIP(ip), true, ip);
  }
  for (const ip of ['196.201.215.1', '8.8.8.8', '10.0.0.1', '', undefined, 'garbage', '196.201.214']) {
    assert.equal(isSafaricomIP(ip), false, String(ip));
  }
});

test('getClientIP: prefers X-Real-IP, else RIGHTMOST X-Forwarded-For (leftmost is spoofable)', () => {
  assert.equal(getClientIP({ headers: { 'x-real-ip': '1.1.1.1', 'x-forwarded-for': '2.2.2.2' } }), '1.1.1.1');
  assert.equal(getClientIP({ headers: { 'x-forwarded-for': `${SAF_IP}, 6.6.6.6` } }), '6.6.6.6');
  assert.equal(getClientIP({ headers: {}, socket: { remoteAddress: '3.3.3.3' } }), '3.3.3.3');
});

test('withCallbackToken appends the token; no-op without one', () => {
  assert.equal(withCallbackToken('https://x.test/api/mpesa/callback', 's3cret'), 'https://x.test/api/mpesa/callback?token=s3cret');
  assert.equal(withCallbackToken('https://x.test/cb', ''), 'https://x.test/cb');
});

test('production: rejects when no token is configured (fail closed)', async () => {
  process.env.DARAJA_ENV = 'production';
  assert.equal(await run({ headers: { 'x-real-ip': SAF_IP } }), 403);
});

test('token: wrong or missing token is rejected, even from a Safaricom IP', async () => {
  process.env.DARAJA_ENV = 'production';
  process.env.MPESA_CALLBACK_TOKEN = 'correct-token';
  assert.equal(await run({ headers: { 'x-real-ip': SAF_IP } }), 403);
  assert.equal(await run({ query: { token: 'wrong-token!' }, headers: { 'x-real-ip': SAF_IP } }), 403);
  assert.equal(await run({ query: { token: 'correct-token' }, headers: { 'x-real-ip': SAF_IP } }), 'next');
});

test('IP check: log mode (default) lets a valid-token callback through from an unknown IP', async () => {
  process.env.DARAJA_ENV = 'production';
  process.env.MPESA_CALLBACK_TOKEN = 't';
  assert.equal(await run({ query: { token: 't' }, headers: { 'x-real-ip': '9.9.9.9' } }), 'next');
});

test('IP check: enforce mode blocks unknown IPs and spoofed leftmost X-Forwarded-For', async () => {
  process.env.DARAJA_ENV = 'production';
  process.env.MPESA_CALLBACK_TOKEN = 't';
  process.env.MPESA_IP_CHECK = 'enforce';
  assert.equal(await run({ query: { token: 't' }, headers: { 'x-real-ip': '9.9.9.9' } }), 403);
  assert.equal(await run({ query: { token: 't' }, headers: { 'x-forwarded-for': `${SAF_IP}, 9.9.9.9` } }), 403);
  assert.equal(await run({ query: { token: 't' }, headers: { 'x-real-ip': SAF_IP } }), 'next');
});

test('sandbox without a token stays open for local/ngrok testing', async () => {
  assert.equal(await run({ headers: { 'x-real-ip': '9.9.9.9' } }), 'next');
});
