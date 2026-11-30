// Moves every plaintext users/{uid}.passkey into business_secrets/{uid}
// (AES-256-GCM, lib/secretBox) and deletes the plaintext field. Also
// re-encrypts secrets written with an older key, so it doubles as key rotation.
// Safe to run any number of times.
const { storePasskey, secretsRef } = require('../src/services/businessCredentials');
const { decrypt, encrypt, keyIdOf, currentKeyId } = require('../src/lib/secretBox');
const { FieldValue } = require('firebase-admin/firestore');

module.exports = {
  description: 'Encrypt M-Pesa passkeys at rest',
  rerunnable: true, // runs every time: also performs key rotation
  async up({ db, log }) {
    let moved = 0; let rotated = 0;
    const users = await db.collection('users').get();
    for (const d of users.docs) {
      const { passkey } = d.data();
      if (passkey) { await storePasskey(d.id, passkey); moved += 1; }
    }
    const secrets = await db.collection('business_secrets').get();
    for (const d of secrets.docs) {
      const box = d.data().passkeyEnc;
      if (box && keyIdOf(box) !== currentKeyId()) {
        await secretsRef(d.id).update({ passkeyEnc: encrypt(decrypt(box)), updatedAt: FieldValue.serverTimestamp() });
        rotated += 1;
      }
    }
    log(`encrypted ${moved} plaintext passkey(s), re-encrypted ${rotated} with key ${currentKeyId()}`);
  },
};
