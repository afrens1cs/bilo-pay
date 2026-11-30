// Merchants' M-Pesa credentials. The shortcode, account type and account
// number are not secret and live on users/{uid} (the dashboard shows them).
// The Daraja passkey is encrypted (lib/secretBox) in business_secrets/{uid},
// which no client can read or write. Every change is audited.

const { FieldValue } = require('firebase-admin/firestore');
const { db } = require('../config/firebase');
const { encrypt, decrypt, keyIdOf } = require('../lib/secretBox');
const { audit } = require('./audit');

const secretsRef = (businessId) => db.collection('business_secrets').doc(businessId);

class CredentialsError extends Error {}

function validateMpesaInput({ shortcode, passkey, accountType, accountNumber, storeNumber }) {
  const sc = String(shortcode ?? '').trim();
  if (!/^\d{5,10}$/.test(sc)) throw new CredentialsError('Enter a valid shortcode (5 to 10 digits).');
  if (!['paybill', 'till'].includes(accountType)) throw new CredentialsError('Account type must be Paybill or Till.');
  const acc = String(accountNumber ?? '').trim();
  if (accountType === 'paybill' && !acc) throw new CredentialsError('Enter the account number customers pay to.');
  if (acc.length > 40) throw new CredentialsError('Account number is too long.');
  const pk = passkey == null ? '' : String(passkey).trim();
  if (pk && (pk.length < 10 || pk.length > 200)) throw new CredentialsError('That passkey doesn’t look right.');
  const store = String(storeNumber ?? '').trim();
  if (accountType === 'till' && store && !/^\d{5,10}$/.test(store)) throw new CredentialsError('Enter a valid store number (5 to 10 digits), or leave it blank.');
  return {
    shortcode: sc, passkey: pk || null, accountType,
    accountNumber: accountType === 'paybill' ? acc : (acc || null),
    storeNumber: accountType === 'till' ? (store || null) : null,
  };
}

// Saves credentials. `passkey` may be omitted to keep the stored one.
async function saveMpesaCredentials(businessId, input, { actor, req } = {}) {
  const v = validateMpesaInput(input);
  const userRef = db.collection('users').doc(businessId);

  const changed = await db.runTransaction(async (tx) => {
    const [userSnap, secretSnap] = await Promise.all([tx.get(userRef), tx.get(secretsRef(businessId))]);
    if (!userSnap.exists) throw new CredentialsError('Business not found.');
    const before = userSnap.data();
    const hasPasskey = secretSnap.exists || !!before.passkey;
    if (!v.passkey && !hasPasskey) throw new CredentialsError('Enter your Daraja passkey.');

    const passkey = v.passkey || (secretSnap.exists ? null : before.passkey); // migrate a legacy plaintext one
    if (passkey) {
      tx.set(secretsRef(businessId), { passkeyEnc: encrypt(passkey), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    }
    tx.update(userRef, {
      shortcode: v.shortcode,
      accountType: v.accountType,
      accountNumber: v.accountNumber,
      storeNumber: v.storeNumber,
      passkey: FieldValue.delete(),
      mpesaPasskeySet: true,
      mpesaUpdatedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return {
      shortcode: before.shortcode !== v.shortcode,
      accountType: before.accountType !== v.accountType,
      accountNumber: (before.accountNumber || null) !== v.accountNumber,
      storeNumber: (before.storeNumber || null) !== v.storeNumber,
      passkey: !!v.passkey,
    };
  });

  await audit(businessId, 'settings.mpesa_updated', {
    actor, req,
    meta: { changed: Object.keys(changed).filter((k) => changed[k]), accountType: v.accountType },
  });
  return { shortcode: v.shortcode, accountType: v.accountType, accountNumber: v.accountNumber, storeNumber: v.storeNumber, mpesaPasskeySet: true };
}

// Low-level: encrypt and store a passkey, removing any plaintext copy.
// Used by the seed/update scripts and the migration.
async function storePasskey(businessId, passkey) {
  const batch = db.batch();
  batch.set(secretsRef(businessId), { passkeyEnc: encrypt(String(passkey).trim()), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  batch.set(db.collection('users').doc(businessId), { passkey: FieldValue.delete(), mpesaPasskeySet: true }, { merge: true });
  await batch.commit();
}

// The decrypted passkey for a business (falls back to a legacy plaintext
// field until the migration has run). Backend use only, never send it out.
async function loadPasskey(businessId, biz = null) {
  const snap = await secretsRef(businessId).get();
  if (snap.exists && snap.data().passkeyEnc) return decrypt(snap.data().passkeyEnc);
  return biz?.passkey || null;
}

module.exports = { saveMpesaCredentials, storePasskey, loadPasskey, validateMpesaInput, CredentialsError, secretsRef, keyIdOf };
