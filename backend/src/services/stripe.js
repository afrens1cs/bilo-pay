const Stripe = require('stripe');
const { db } = require('../config/firebase');
const { FieldValue } = require('firebase-admin/firestore');

function getStripe() {
  if (!process.env.STRIPE_SECRET_KEY) {
    throw new Error('STRIPE_SECRET_KEY is not set');
  }
  return new Stripe(process.env.STRIPE_SECRET_KEY);
}

async function createConnectedAccount(businessId, email) {
  const stripe = getStripe();
  const account = await stripe.accounts.create({
    type: 'express',
    email,
    metadata: { businessId },
    capabilities: {
      card_payments: { requested: true },
      transfers: { requested: true },
    },
  });

  await db.collection('users').doc(businessId).update({
    stripeAccountId: account.id,
    stripeOnboardingComplete: false,
    updatedAt: FieldValue.serverTimestamp(),
  });

  console.log(`[Stripe] Connected account created: ${account.id} for business ${businessId}`);
  return account;
}

async function createAccountLink(accountId, returnUrl, refreshUrl) {
  const stripe = getStripe();
  return stripe.accountLinks.create({
    account: accountId,
    return_url: returnUrl,
    refresh_url: refreshUrl,
    type: 'account_onboarding',
  });
}

// KES is a zero-decimal currency in Stripe — amount is whole KES, not cents
async function createPaymentIntent(amount, currency, connectedAccountId, metadata) {
  const stripe = getStripe();
  return stripe.paymentIntents.create({
    amount,
    currency: currency.toLowerCase(),
    metadata,
    transfer_data: {
      destination: connectedAccountId,
    },
  });
}

async function retrievePaymentIntent(paymentIntentId) {
  const stripe = getStripe();
  return stripe.paymentIntents.retrieve(paymentIntentId);
}

function constructWebhookEvent(rawBody, signature) {
  if (!process.env.STRIPE_WEBHOOK_SECRET) {
    throw new Error('STRIPE_WEBHOOK_SECRET is not set');
  }
  const stripe = getStripe();
  return stripe.webhooks.constructEvent(rawBody, signature, process.env.STRIPE_WEBHOOK_SECRET);
}

module.exports = {
  createConnectedAccount,
  createAccountLink,
  createPaymentIntent,
  retrievePaymentIntent,
  constructWebhookEvent,
};
