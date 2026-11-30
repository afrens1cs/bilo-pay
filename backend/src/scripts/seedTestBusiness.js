require('dotenv').config();

// Initialize Firebase
require('../config/firebase');

const { db } = require('../config/firebase');
const { FieldValue } = require('firebase-admin/firestore');
const { storePasskey } = require('../services/businessCredentials');

const BUSINESS_ID = 'test-business-001';

async function seed() {
  console.log('[Seed] Creating test business in Firestore...');

  await db.collection('users').doc(BUSINESS_ID).set({
    businessId: BUSINESS_ID,
    shortcode: process.env.DARAJA_SHORTCODE,
    accountNumber: process.env.DARAJA_ACCOUNT_NUMBER || null,
    accountType: process.env.DARAJA_ACCOUNT_TYPE || 'paybill',
    ghlLocationId: process.env.GHL_LOCATION_ID || null,
    stripeAccountId: null,
    stripeOnboardingComplete: false,
    isActive: true,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });

  if (process.env.DARAJA_PASSKEY) await storePasskey(BUSINESS_ID, process.env.DARAJA_PASSKEY); // encrypted, never on users/{id}
  console.log(`[Seed] ✓ Business document written`);
  console.log(`[Seed]   businessId   : ${BUSINESS_ID}`);
  console.log(`[Seed]   shortcode    : ${process.env.DARAJA_SHORTCODE}`);
  console.log(`[Seed]   accountNumber: ${process.env.DARAJA_ACCOUNT_NUMBER || '(none)'}`);
  console.log(`[Seed]   accountType  : ${process.env.DARAJA_ACCOUNT_TYPE || 'paybill'}`);
  console.log(`[Seed]   ghlLocation  : ${process.env.GHL_LOCATION_ID || '(none)'}`);

  // Optional: create a test Stripe Express account (only if STRIPE_SECRET_KEY is configured)
  if (process.env.STRIPE_SECRET_KEY) {
    try {
      const Stripe = require('stripe');
      const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

      const account = await stripe.accounts.create({
        type: 'express',
        email: 'test@bilohub.test',
        metadata: { businessId: BUSINESS_ID },
        capabilities: {
          card_payments: { requested: true },
          transfers: { requested: true },
        },
      });

      await db.collection('users').doc(BUSINESS_ID).update({
        stripeAccountId: account.id,
        updatedAt: FieldValue.serverTimestamp(),
      });

      console.log(`[Seed] ✓ Stripe Connect account created: ${account.id}`);
    } catch (err) {
      console.warn(`[Seed] Stripe account creation skipped: ${err.message}`);
    }
  } else {
    console.log('[Seed] STRIPE_SECRET_KEY not configured — skipping Stripe account creation');
  }

  console.log('\n[Seed] Use this businessId in curl tests:');
  console.log(`  businessId: ${BUSINESS_ID}`);

  process.exit(0);
}

seed().catch((err) => {
  console.error('[Seed] Fatal error:', err.message);
  process.exit(1);
});
