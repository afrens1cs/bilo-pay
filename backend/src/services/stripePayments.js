// Stripe card payments in the `transactions` table (source 'stripe'), next to
// M-Pesa and Pesapal. Row id = PaymentIntent id.
//
// Stripe amounts are in the currency's smallest unit (KES 500.00 → 50000);
// `transactions.amount` is in whole units like every other payment, so amounts
// are converted here. The raw Stripe amount is kept in provider_data.amountMinor.

const db = require('../config/db');

// Currencies Stripe treats as having no minor unit.
// https://docs.stripe.com/currencies#zero-decimal
const ZERO_DECIMAL = new Set(['bif', 'clp', 'djf', 'gnf', 'jpy', 'kmf', 'krw', 'mga', 'pyg', 'rwf', 'ugx', 'vnd', 'vuv', 'xaf', 'xof', 'xpf']);

function fromMinor(amountMinor, currency) {
  const n = Number(amountMinor);
  if (!Number.isFinite(n)) return 0;
  return ZERO_DECIMAL.has(String(currency || '').toLowerCase()) ? n : Math.round(n) / 100;
}

// Last 4 digits only, as the M-Pesa rows store it.
function maskPhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  return digits.length >= 4 ? digits.slice(-4).padStart(12, '*') : null;
}

// Called right after Stripe creates the PaymentIntent. Idempotent on its id.
async function recordStripeIntent({ intentId, businessId, amountMinor, currency, stripeAccountId, ghlLocationId, customerPhone, customerEmail, description }) {
  await db.insert('transactions', {
    id: intentId,
    businessId,
    source: 'stripe',
    status: 'pending',
    amount: fromMinor(amountMinor, currency),
    currency: String(currency).toUpperCase(),
    phone: maskPhone(customerPhone),
    customerEmail: customerEmail || null,
    accountRef: description || null,
    ghlLocationId: ghlLocationId || null,
    providerData: { stripeAccountId: stripeAccountId || null, amountMinor: Number(amountMinor) },
  }, { onConflict: 'do nothing', returning: null });
}

// The row for a webhook's PaymentIntent, created from the intent if the
// create-payment-intent insert never landed. null if the business is unknown.
async function rowFor(c, intent) {
  const row = await c.one('select * from transactions where id = $1 for update', [intent.id]);
  if (row) return row;
  const businessId = intent.metadata?.businessId;
  const biz = businessId ? await c.one('select id, ghl_location_id from businesses where id = $1', [businessId]) : null;
  if (!biz) {
    console.error(`[RECONCILE] Stripe ${intent.id} has no known business (${businessId || '-'}) — not recorded`);
    return null;
  }
  console.warn(`[Stripe] ${intent.id} had no pending row — created from the webhook`);
  return c.insert('transactions', {
    id: intent.id,
    businessId: biz.id,
    source: 'stripe',
    status: 'pending',
    amount: fromMinor(intent.amount, intent.currency),
    currency: String(intent.currency || '').toUpperCase() || 'KES',
    phone: maskPhone(intent.metadata?.customerPhone),
    customerEmail: intent.metadata?.customerEmail || intent.receipt_email || null,
    accountRef: intent.metadata?.description || intent.description || null,
    ghlLocationId: biz.ghlLocationId || null,
    providerData: { amountMinor: Number(intent.amount) },
  });
}

// payment_intent.succeeded. Returns true the first time only (Stripe resends).
async function recordStripeSuccess(intent) {
  return db.tx(async (c) => {
    const row = await rowFor(c, intent);
    if (!row || row.source !== 'stripe' || row.status === 'success') return false;
    const amountMinor = intent.amount_received ?? intent.amount;
    await c.update('transactions', { id: intent.id }, {
      status: 'success',
      paidAmount: fromMinor(amountMinor, intent.currency),
      receiptNumber: intent.id,
      confirmedBy: 'stripe',
      completedAt: db.NOW,
      updatedAt: db.NOW,
      providerData: { ...(row.providerData || {}), amountReceivedMinor: Number(amountMinor), latestCharge: intent.latest_charge || null },
    }, { returning: null });
    return true;
  });
}

// payment_intent.payment_failed. A later success still wins (customers retry
// the same PaymentIntent), so only a pending or failed row is updated.
async function recordStripeFailure(intent, failureMessage) {
  return db.tx(async (c) => {
    const row = await rowFor(c, intent);
    if (!row || row.source !== 'stripe' || row.status === 'success') return false;
    await c.update('transactions', { id: intent.id }, {
      status: 'failed',
      failureReason: 'card_failed',
      failureLabel: failureMessage || 'Card payment failed',
      resultDesc: failureMessage || null,
      failedBy: 'stripe',
      failedAt: db.NOW,
      updatedAt: db.NOW,
    }, { returning: null });
    return true;
  });
}

module.exports = { recordStripeIntent, recordStripeSuccess, recordStripeFailure, fromMinor, maskPhone, ZERO_DECIMAL };
