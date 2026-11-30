require('dotenv').config();
require('../config/firebase');

const { db } = require('../config/firebase');
const { FieldValue } = require('firebase-admin/firestore');
const { storePasskey } = require('../services/businessCredentials');

const BUSINESS_ID = process.env.BUSINESS_ID || 'test-business-001';

async function update() {
  const data = {
    shortcode: process.env.DARAJA_SHORTCODE,
    accountNumber: process.env.DARAJA_ACCOUNT_NUMBER || null,
    accountType: process.env.DARAJA_ACCOUNT_TYPE || 'paybill',
    ghlLocationId: process.env.GHL_LOCATION_ID || null,
    isActive: true,
    updatedAt: FieldValue.serverTimestamp(),
  };

  // Remove undefined / null fields that were not provided
  Object.keys(data).forEach((k) => data[k] === undefined && delete data[k]);

  await db.collection('users').doc(BUSINESS_ID).set(data, { merge: true });
  if (process.env.DARAJA_PASSKEY) await storePasskey(BUSINESS_ID, process.env.DARAJA_PASSKEY); // encrypted, never on users/{id}

  console.log(`[Update] ✓ Updated business: ${BUSINESS_ID}`);
  Object.entries(data).forEach(([k, v]) => {
    if (k === 'passkey') return;
    console.log(`[Update]   ${k}: ${v}`);
  });
  process.exit(0);
}

update().catch((err) => {
  console.error('[Update] Fatal:', err.message);
  process.exit(1);
});
