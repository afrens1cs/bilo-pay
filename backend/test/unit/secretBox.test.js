const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const key = () => crypto.randomBytes(32).toString('base64');
const fresh = () => { delete require.cache[require.resolve('../../src/lib/secretBox')]; return require('../../src/lib/secretBox'); };

beforeEach(() => { delete process.env.APP_ENV; delete process.env.DARAJA_ENV; });

test('encrypt/decrypt round-trips and never contains the plaintext', () => {
  process.env.CREDENTIALS_ENC_KEYS = `k1:${key()}`;
  const box = fresh();
  const c = box.encrypt('bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919');
  assert.ok(!c.includes('bfb279f9'));
  assert.equal(box.keyIdOf(c), 'k1');
  assert.equal(box.decrypt(c), 'bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919');
  assert.notEqual(box.encrypt('same'), box.encrypt('same')); // random IV
});

test('tampered ciphertext is rejected (GCM auth tag)', () => {
  process.env.CREDENTIALS_ENC_KEYS = `k1:${key()}`;
  const box = fresh();
  const parts = box.encrypt('secret').split(':');
  parts[3] = Buffer.from('evil').toString('base64url');
  assert.throws(() => box.decrypt(parts.join(':')));
});

test('rotation: new first key encrypts, old key still decrypts', () => {
  const k1 = key();
  process.env.CREDENTIALS_ENC_KEYS = `k1:${k1}`;
  const old = fresh().encrypt('pk');
  process.env.CREDENTIALS_ENC_KEYS = `k2:${key()},k1:${k1}`;
  const box = fresh();
  assert.equal(box.decrypt(old), 'pk');
  assert.equal(box.keyIdOf(box.encrypt('pk')), 'k2');
  assert.equal(box.currentKeyId(), 'k2');
});

test('production refuses to run without a key; dev falls back', () => {
  delete process.env.CREDENTIALS_ENC_KEYS;
  assert.doesNotThrow(() => fresh().assertConfigured());
  process.env.APP_ENV = 'production';
  assert.throws(() => fresh().assertConfigured(), /CREDENTIALS_ENC_KEYS/);
});

test('malformed key config is rejected', () => {
  assert.throws(() => fresh().parseKeys('k1:short'), /32 bytes/);
});

test('hashId is stable, keyed and not reversible-looking', () => {
  process.env.CREDENTIALS_ENC_KEYS = `k1:${key()}`;
  const box = fresh();
  const a = box.hashId('254712345678', 'rl-phone');
  assert.equal(a, box.hashId('254712345678', 'rl-phone'));
  assert.notEqual(a, box.hashId('254712345678', 'rl-ip'));
  assert.ok(!a.includes('5678'));
});
