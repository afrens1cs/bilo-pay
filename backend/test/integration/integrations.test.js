// Firestore-emulator tests for per-school integration keys and the auth
// middleware that guards invoice endpoints.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');

if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Run via npm run test:integration');

const { db } = require('../../src/config/firebase');
const {
  rotateAcuemevoKey, revokeAcuemevoKey, resolveApiKey, getAcuemevoConfig,
  setAcuemevoCallbackUrl, ensureSigningSecret, rotateSigningSecret,
} = require('../../src/services/integrations');
const { integrationOrFirebaseAuth } = require('../../src/middleware/integrationAuth');
const { hashKey } = require('../../src/lib/integrationKeys');

async function clearFirestore() {
  const project = process.env.GCLOUD_PROJECT || 'demo-bilohub';
  await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${project}/databases/(default)/documents`, { method: 'DELETE' });
}

const ENV = ['APP_ENV', 'DARAJA_ENV', 'ACUEMEVO_WEBHOOK_SECRET'];
let saved;
beforeEach(async () => {
  await clearFirestore();
  saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  ENV.forEach((k) => delete process.env[k]);
});
afterEach(() => { ENV.forEach((k) => (saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]))); });

// Runs the middleware → 'next' or the status it sent, plus the req.
function run({ token, body = {} } = {}) {
  return new Promise((resolve) => {
    const req = { headers: token ? { authorization: `Bearer ${token}` } : {}, body };
    const res = { status: (code) => ({ json: (j) => resolve({ result: code, error: j.error, req }) }) };
    integrationOrFirebaseAuth(req, res, () => resolve({ result: 'next', req }));
  });
}

test('key is stored only as a hash and resolves to its business', async () => {
  const key = await rotateAcuemevoKey('dck');
  const cfg = await getAcuemevoConfig('dck');
  assert.equal(cfg.keyHash, hashKey(key));
  assert.equal(cfg.keyLast4, key.slice(-4));
  assert.ok(cfg.signingSecret.startsWith('whsec_'), 'signing secret created with first key');
  assert.ok(!JSON.stringify(cfg).includes(key), 'plaintext key never stored');
  assert.deepEqual(await resolveApiKey(key), { businessId: 'dck', provider: 'acuemevo' });
});

test('rotating revokes the old key; revoke removes it', async () => {
  const k1 = await rotateAcuemevoKey('dck');
  const secret1 = (await getAcuemevoConfig('dck')).signingSecret;
  const k2 = await rotateAcuemevoKey('dck');
  assert.equal(await resolveApiKey(k1), null);
  assert.equal((await resolveApiKey(k2)).businessId, 'dck');
  assert.equal((await getAcuemevoConfig('dck')).signingSecret, secret1, 'key rotation keeps the signing secret');
  await revokeAcuemevoKey('dck');
  assert.equal(await resolveApiKey(k2), null);
  assert.equal((await getAcuemevoConfig('dck')).keyHash, undefined);
});

test('callback URL and signing secret', async () => {
  await setAcuemevoCallbackUrl('dck', 'https://acuemevo.example.com/hook');
  assert.equal((await getAcuemevoConfig('dck')).callbackUrl, 'https://acuemevo.example.com/hook');
  const s1 = await ensureSigningSecret('dck');
  assert.equal(await ensureSigningSecret('dck'), s1, 'stable until rotated');
  const s2 = await rotateSigningSecret('dck');
  assert.notEqual(s2, s1);
  await setAcuemevoCallbackUrl('dck', null);
  assert.equal((await getAcuemevoConfig('dck')).callbackUrl, undefined);
});

test('middleware: valid key acts for ITS business and fills businessId', async () => {
  const key = await rotateAcuemevoKey('dck');
  const r = await run({ token: key, body: {} });
  assert.equal(r.result, 'next');
  assert.equal(r.req.body.businessId, 'dck');
  assert.equal(r.req.integration.businessId, 'dck');
  assert.equal(r.req.user, undefined);
});

test('middleware: a key cannot act for another business', async () => {
  const key = await rotateAcuemevoKey('dck');
  assert.equal((await run({ token: key, body: { businessId: 'other-school' } })).result, 403);
});

test('middleware: unknown or revoked key → 401', async () => {
  assert.equal((await run({ token: 'bhk_' + 'x'.repeat(32) })).result, 401);
  const key = await rotateAcuemevoKey('dck');
  await revokeAcuemevoKey('dck');
  assert.equal((await run({ token: key })).result, 401);
});

test('middleware PRODUCTION: no auth → 401, legacy shared secret ignored', async () => {
  process.env.APP_ENV = 'production';
  assert.equal((await run({ body: { businessId: 'dck' } })).result, 401);
  process.env.ACUEMEVO_WEBHOOK_SECRET = 'shared-secret';
  assert.equal((await run({ token: 'shared-secret', body: { businessId: 'dck' } })).result, 401);
});

test('middleware PRODUCTION implied by DARAJA_ENV=production', async () => {
  process.env.DARAJA_ENV = 'production';
  assert.equal((await run({ body: { businessId: 'dck' } })).result, 401);
});

test('middleware DEV: legacy shared secret still works for the mock school; wrong secret refused', async () => {
  process.env.ACUEMEVO_WEBHOOK_SECRET = 'shared-secret';
  assert.equal((await run({ token: 'shared-secret', body: { businessId: 'dck' } })).result, 'next');
  assert.equal((await run({ token: 'wrong', body: { businessId: 'dck' } })).result, 401);
  assert.equal((await run({ body: { businessId: 'dck' } })).result, 401);
});

test('middleware DEV with no secret configured stays open for local testing', async () => {
  assert.equal((await run({ body: { businessId: 'dck' } })).result, 'next');
});
