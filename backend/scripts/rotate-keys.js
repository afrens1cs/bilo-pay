// Re-encrypts every stored secret with the current (first) CREDENTIALS_ENC_KEYS
// key: M-Pesa passkeys (business_secrets) and stored payer phones
// (transactions.phone_enc). Run it after putting a new key first in the list;
// once it reports nothing left on the old key, the old key can be removed.
// Safe to run any number of times.
//
//   npm run rotate-keys            # re-encrypt
//   npm run rotate-keys -- --list  # count what is still on an older key
require('dotenv').config();
const db = require('../src/config/db');
const { decrypt, encrypt, keyIdOf, currentKeyId } = require('../src/lib/secretBox');

const TARGETS = [
  { table: 'business_secrets', key: 'business_id', col: 'passkey_enc' },
  { table: 'transactions', key: 'id', col: 'phone_enc' },
];

(async () => {
  const listOnly = process.argv.includes('--list');
  const current = currentKeyId();
  for (const { table, key, col } of TARGETS) {
    const rows = await db.query(`select ${key} as k, ${col} as box from ${table} where ${col} is not null`);
    const stale = rows.filter((r) => keyIdOf(r.box) !== current);
    if (listOnly) { console.log(`[rotate-keys] ${table}.${col}: ${stale.length} of ${rows.length} on an older key`); continue; }
    for (const r of stale) {
      // Compare-and-set: skip a row someone rewrote since we read it.
      await db.query(`update ${table} set ${col} = $1 where ${key} = $2 and ${col} = $3`, [encrypt(decrypt(r.box)), r.k, r.box]);
    }
    console.log(`[rotate-keys] ${table}.${col}: re-encrypted ${stale.length} of ${rows.length} with key ${current}`);
  }
  await db.pool.end();
})().catch((e) => { console.error(`[rotate-keys] failed: ${e.message}`); process.exit(1); });
