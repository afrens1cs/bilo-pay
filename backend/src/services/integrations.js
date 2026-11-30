// Per-school integration settings (Acuemevo). Backend-only Firestore data —
// the security rules deny all client access to both collections.
//
//   integrations/{businessId}       { acuemevo: { callbackUrl, keyHash, keyLast4,
//                                     keyCreatedAt, signingSecret, lastDelivery } }
//   integration_keys/{sha256(key)}  { businessId, provider, createdAt }  ← key lookup
//
// The API key itself is never stored — only its hash — so it is shown once.

const { FieldValue } = require('firebase-admin/firestore');
const { db } = require('../config/firebase');
const {
  generateApiKey, hashKey, generateSigningSecret, last4,
} = require('../lib/integrationKeys');

const integrationRef = (businessId) => db.collection('integrations').doc(businessId);
const keyRef = (hash) => db.collection('integration_keys').doc(hash);

async function getAcuemevoConfig(businessId) {
  const snap = await integrationRef(businessId).get();
  return (snap.exists && snap.data().acuemevo) || {};
}

// Issues a new API key, revoking the previous one atomically. Returns the
// plaintext key — the only time it is ever available.
async function rotateAcuemevoKey(businessId) {
  const apiKey = generateApiKey();
  const newHash = hashKey(apiKey);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(integrationRef(businessId));
    const cur = (snap.exists && snap.data().acuemevo) || {};
    if (cur.keyHash) tx.delete(keyRef(cur.keyHash));
    tx.create(keyRef(newHash), { businessId, provider: 'acuemevo', createdAt: FieldValue.serverTimestamp() });
    tx.set(integrationRef(businessId), {
      acuemevo: {
        keyHash: newHash,
        keyLast4: last4(apiKey),
        keyCreatedAt: FieldValue.serverTimestamp(),
        // Created with the first key so outbound notifications can be signed.
        ...(cur.signingSecret ? {} : { signingSecret: generateSigningSecret() }),
      },
    }, { merge: true });
  });
  return apiKey;
}

async function revokeAcuemevoKey(businessId) {
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(integrationRef(businessId));
    const cur = (snap.exists && snap.data().acuemevo) || {};
    if (cur.keyHash) tx.delete(keyRef(cur.keyHash));
    tx.set(integrationRef(businessId), {
      acuemevo: { keyHash: FieldValue.delete(), keyLast4: FieldValue.delete(), keyCreatedAt: FieldValue.delete() },
    }, { merge: true });
  });
}

// Returns { businessId, provider } for a valid key, else null.
async function resolveApiKey(apiKey) {
  const snap = await keyRef(hashKey(apiKey)).get();
  return snap.exists ? { businessId: snap.data().businessId, provider: snap.data().provider } : null;
}

async function setAcuemevoCallbackUrl(businessId, callbackUrl) {
  await integrationRef(businessId).set({
    acuemevo: { callbackUrl: callbackUrl || FieldValue.delete(), callbackUpdatedAt: FieldValue.serverTimestamp() },
  }, { merge: true });
}

// Returns the signing secret, creating one if missing.
async function ensureSigningSecret(businessId) {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(integrationRef(businessId));
    const cur = (snap.exists && snap.data().acuemevo) || {};
    if (cur.signingSecret) return cur.signingSecret;
    const signingSecret = generateSigningSecret();
    tx.set(integrationRef(businessId), { acuemevo: { signingSecret } }, { merge: true });
    return signingSecret;
  });
}

async function rotateSigningSecret(businessId) {
  const signingSecret = generateSigningSecret();
  await integrationRef(businessId).set({
    acuemevo: { signingSecret, signingRotatedAt: FieldValue.serverTimestamp() },
  }, { merge: true });
  return signingSecret;
}

// Last delivery result, shown on the dashboard so the school/Arturo can debug.
async function recordDelivery(businessId, delivery) {
  await integrationRef(businessId).set({
    acuemevo: { lastDelivery: { ...delivery, at: FieldValue.serverTimestamp() } },
  }, { merge: true });
}

module.exports = {
  getAcuemevoConfig, rotateAcuemevoKey, revokeAcuemevoKey, resolveApiKey,
  setAcuemevoCallbackUrl, ensureSigningSecret, rotateSigningSecret, recordDelivery,
};
