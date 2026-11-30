const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const {
  generateApiKey, hashKey, looksLikeApiKey, generateSigningSecret, signPayload,
  timingSafeEqualStr, isPrivateIp, validateCallbackUrl, isPublicHost,
} = require('../../src/lib/integrationKeys');

test('API keys: prefixed, unique, hash is stable sha256', () => {
  const a = generateApiKey(); const b = generateApiKey();
  assert.match(a, /^bhk_[A-Za-z0-9_-]{32}$/);
  assert.notEqual(a, b);
  assert.equal(hashKey(a), crypto.createHash('sha256').update(a).digest('hex'));
  assert.equal(looksLikeApiKey(a), true);
  assert.equal(looksLikeApiKey('eyJhbGciOi.firebase.token'), false);
  assert.equal(looksLikeApiKey('bhk_'), false);
});

test('signing secret format', () => {
  assert.match(generateSigningSecret(), /^whsec_[A-Za-z0-9_-]{32}$/);
});

test('signPayload matches an independent HMAC and changes with any input', () => {
  const body = '{"event":"invoice.paid","amount":10}';
  const expected = 'v1=' + crypto.createHmac('sha256', 's3').update(`1700000000.${body}`).digest('hex');
  assert.equal(signPayload('s3', 1700000000, body), expected);
  assert.notEqual(signPayload('s3', 1700000001, body), expected);
  assert.notEqual(signPayload('s4', 1700000000, body), expected);
  assert.notEqual(signPayload('s3', 1700000000, body + ' '), expected);
});

test('timingSafeEqualStr', () => {
  assert.equal(timingSafeEqualStr('abc', 'abc'), true);
  assert.equal(timingSafeEqualStr('abc', 'abd'), false);
  assert.equal(timingSafeEqualStr('abc', 'abcd'), false);
  assert.equal(timingSafeEqualStr(undefined, ''), true);
});

test('isPrivateIp', () => {
  for (const ip of ['10.0.0.1', '127.0.0.1', '169.254.169.254', '172.16.5.4', '172.31.255.255', '192.168.1.1', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1', '[::1]']) {
    assert.equal(isPrivateIp(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '196.201.214.200', '172.32.0.1', '2606:4700::1111']) {
    assert.equal(isPrivateIp(ip), false, ip);
  }
});

test('validateCallbackUrl', () => {
  assert.equal(validateCallbackUrl('https://acuemevo.example.com/hooks/bilohub', { production: true }), null);
  assert.match(validateCallbackUrl('http://acuemevo.example.com/x', { production: true }), /https/);
  assert.equal(validateCallbackUrl('http://acuemevo.example.com/x', { production: false }), null);
  assert.match(validateCallbackUrl('not a url'), /full URL/);
  assert.match(validateCallbackUrl('ftp://x.com'), /https/);
  assert.match(validateCallbackUrl('https://user:pw@x.com'), /username/);
  for (const u of ['https://localhost/x', 'https://api.localhost', 'https://db.internal/x', 'https://printer.local', 'https://169.254.169.254/latest', 'https://10.1.2.3/', 'https://[::1]/']) {
    assert.match(validateCallbackUrl(u), /public address/, u);
  }
});

test('isPublicHost rejects private IP literals and unresolvable names', async () => {
  assert.equal(await isPublicHost('127.0.0.1'), false);
  assert.equal(await isPublicHost('8.8.8.8'), true);
  assert.equal(await isPublicHost('localhost'), false);
  assert.equal(await isPublicHost('does-not-exist.invalid'), false);
});
