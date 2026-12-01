// Merchants' M-Pesa credentials. The shortcode, account type and account
// number are not secret and live on businesses (the dashboard shows them).
// The Daraja passkey is encrypted (lib/secretBox) in business_secrets,
// which no client can read or write. Every change is audited.

const db = require('../config/db');
const { encrypt, decrypt, keyIdOf } = require('../lib/secretBox');
const { audit } = require('./audit');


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

  const changed = await db.tx(async (c) => {
    const before = await c.one('select * from businesses where id = $1 for update', [businessId]);
    if (!before) throw new CredentialsError('Business not found.');
    const secret = await c.one('select 1 from business_secrets where business_id = $1', [businessId]);
    if (!v.passkey && !secret) throw new CredentialsError('Enter your Daraja passkey.');

    if (v.passkey) {
      await c.insert('business_secrets', { businessId, passkeyEnc: encrypt(v.passkey), updatedAt: db.NOW },
        { onConflict: 'businessId', returning: null });
    }
    await c.update('businesses', { id: businessId }, {
      shortcode: v.shortcode,
      accountType: v.accountType,
      accountNumber: v.accountNumber,
      storeNumber: v.storeNumber,
      mpesaPasskeySet: true,
      mpesaUpdatedAt: db.NOW,
    }, { returning: null });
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

// Low-level: encrypt and store a passkey. Used by the seed/update scripts.
async function storePasskey(businessId, passkey) {
  await db.tx(async (c) => {
    await c.insert('business_secrets', { businessId, passkeyEnc: encrypt(String(passkey).trim()), updatedAt: db.NOW },
      { onConflict: 'businessId', returning: null });
    await c.update('businesses', { id: businessId }, { mpesaPasskeySet: true }, { returning: null });
  });
}

// The decrypted passkey for a business. Backend use only, never send it out.
async function loadPasskey(businessId) {
  const row = await db.one('select passkey_enc from business_secrets where business_id = $1', [businessId]);
  return row?.passkeyEnc ? decrypt(row.passkeyEnc) : null;
}

module.exports = { saveMpesaCredentials, storePasskey, loadPasskey, validateMpesaInput, CredentialsError, keyIdOf };
