require('dotenv').config();
const db = require('../config/db');
const { storePasskey } = require('../services/businessCredentials');

const BUSINESS_ID = process.env.BUSINESS_ID || 'test-business-001';

async function update() {
  const data = {
    shortcode: process.env.DARAJA_SHORTCODE,
    accountNumber: process.env.DARAJA_ACCOUNT_NUMBER || null,
    accountType: process.env.DARAJA_ACCOUNT_TYPE || 'paybill',
    ghlLocationId: process.env.GHL_LOCATION_ID || null,
    isActive: true,
  };

  // Remove undefined / null fields that were not provided
  Object.keys(data).forEach((k) => data[k] === undefined && delete data[k]);

  // Upsert: creates the business if it doesn't exist, else updates only these fields.
  await db.insert('businesses', { id: BUSINESS_ID, ...data }, { onConflict: 'id', returning: null });
  if (process.env.DARAJA_PASSKEY) await storePasskey(BUSINESS_ID, process.env.DARAJA_PASSKEY); // encrypted, in business_secrets

  console.log(`[Update] ✓ Updated business: ${BUSINESS_ID}`);
  Object.entries(data).forEach(([k, v]) => {
    if (k === 'passkey') return;
    console.log(`[Update]   ${k}: ${v}`);
  });
  await db.pool.end();
}

update().catch((err) => {
  console.error('[Update] Fatal:', err.message);
  process.exit(1);
});
