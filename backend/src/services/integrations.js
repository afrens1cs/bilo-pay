// Per-school integration settings (Acuemevo). Backend-only data — RLS gives
// clients no access to either table.
//
//   integrations      (business_id, acuemevo_callback_url, acuemevo_key_hash, acuemevo_key_last4,
//                      acuemevo_key_created_at, acuemevo_signing_secret, acuemevo_last_delivery, ...)
//   integration_keys  (key_hash -> business_id, provider)   ← key lookup
//
// The API key itself is never stored — only its hash — so it is shown once.

const db = require('../config/db');
const {
  generateApiKey, hashKey, generateSigningSecret, last4,
} = require('../lib/integrationKeys');

const PREFIX = 'acuemevo';

// The Acuemevo settings as one object: { keyHash, keyLast4, callbackUrl, signingSecret, lastDelivery, ... }.
async function getAcuemevoConfig(businessId, c = db) {
  const row = await c.one('select * from integrations where business_id = $1', [businessId]);
  if (!row) return {};
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    if (k.startsWith(PREFIX) && v != null) out[k[PREFIX.length].toLowerCase() + k.slice(PREFIX.length + 1)] = v;
  }
  return out;
}

// Upserts acuemevo settings. `fields` use the short names (callbackUrl, ...).
async function setAcuemevo(c, businessId, fields) {
  const row = { businessId };
  for (const [k, v] of Object.entries(fields)) row[PREFIX + k[0].toUpperCase() + k.slice(1)] = v;
  await c.insert('integrations', row, { onConflict: 'businessId', returning: null });
}

// Issues a new API key, revoking the previous one atomically. Returns the
// plaintext key — the only time it is ever available.
async function rotateAcuemevoKey(businessId) {
  const apiKey = generateApiKey();
  const newHash = hashKey(apiKey);
  await db.tx(async (c) => {
    await c.query('insert into integrations (business_id) values ($1) on conflict do nothing', [businessId]);
    await c.query('select 1 from integrations where business_id = $1 for update', [businessId]);
    const cur = await getAcuemevoConfig(businessId, c);
    if (cur.keyHash) await c.remove('integration_keys', { keyHash: cur.keyHash });
    await c.insert('integration_keys', { keyHash: newHash, businessId, provider: 'acuemevo' }, { returning: null });
    await setAcuemevo(c, businessId, {
      keyHash: newHash,
      keyLast4: last4(apiKey),
      keyCreatedAt: new Date(),
      // Created with the first key so outbound notifications can be signed.
      ...(cur.signingSecret ? {} : { signingSecret: generateSigningSecret() }),
    });
  });
  return apiKey;
}

async function revokeAcuemevoKey(businessId) {
  await db.tx(async (c) => {
    await c.query('delete from integration_keys where business_id = $1 and provider = $2', [businessId, 'acuemevo']);
    await c.query(`update integrations set acuemevo_key_hash = null, acuemevo_key_last4 = null, acuemevo_key_created_at = null
                   where business_id = $1`, [businessId]);
  });
}

// Returns { businessId, provider } for a valid key, else null.
async function resolveApiKey(apiKey) {
  const row = await db.one('select business_id, provider from integration_keys where key_hash = $1', [hashKey(apiKey)]);
  return row ? { businessId: row.businessId, provider: row.provider } : null;
}

async function setAcuemevoCallbackUrl(businessId, callbackUrl) {
  await setAcuemevo(db, businessId, { callbackUrl: callbackUrl || null, callbackUpdatedAt: new Date() });
}

// Returns the signing secret, creating one if missing.
async function ensureSigningSecret(businessId) {
  // Only fills it in when missing, so two callers can't create two secrets.
  await db.query(`insert into integrations (business_id, acuemevo_signing_secret) values ($1, $2)
                  on conflict (business_id) do update set acuemevo_signing_secret =
                    coalesce(integrations.acuemevo_signing_secret, excluded.acuemevo_signing_secret)`,
  [businessId, generateSigningSecret()]);
  return (await getAcuemevoConfig(businessId)).signingSecret;
}

async function rotateSigningSecret(businessId) {
  const signingSecret = generateSigningSecret();
  await setAcuemevo(db, businessId, { signingSecret, signingRotatedAt: new Date() });
  return signingSecret;
}

// Last delivery result, shown on the dashboard so the school/Arturo can debug.
async function recordDelivery(businessId, delivery) {
  await setAcuemevo(db, businessId, { lastDelivery: { ...delivery, at: new Date().toISOString() } });
}

module.exports = {
  getAcuemevoConfig, rotateAcuemevoKey, revokeAcuemevoKey, resolveApiKey,
  setAcuemevoCallbackUrl, ensureSigningSecret, rotateSigningSecret, recordDelivery,
};
