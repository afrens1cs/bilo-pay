const express = require('express');
const { body, validationResult } = require('express-validator');

const {
  createConnectedAccount,
  createAccountLink,
  createPaymentIntent,
  constructWebhookEvent,
} = require('../services/stripe');
const { findOrCreateContact, updateContactPayment, createContactNote } = require('../services/ghl');
const { getBusinessCredentials } = require('../services/daraja');
const db = require('../config/db');
const { recordStripeIntent, recordStripeSuccess, recordStripeFailure, fromMinor } = require('../services/stripePayments');
const { auditEvent } = require('../services/audit');
const { sendPaymentReceiptEmail } = require('../services/email');
const { maskPhone } = require('../lib/phone');
const { verifyUserToken } = require('../middleware/auth');

const router = express.Router();

function validationErrors(req, res) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ success: false, errors: errors.array() });
  }
  return null;
}

// POST /api/stripe/connect — create Stripe Express account + return onboarding URL
router.post(
  '/connect',
  verifyUserToken,
  [
    body('businessId').isString().notEmpty().withMessage('businessId is required'),
    body('email').isEmail().withMessage('Valid email is required'),
    body('returnUrl').isURL().withMessage('returnUrl must be a valid URL'),
    body('refreshUrl').isURL().withMessage('refreshUrl must be a valid URL'),
  ],
  async (req, res) => {
    const err = validationErrors(req, res);
    if (err) return;

    const { businessId, email, returnUrl, refreshUrl } = req.body;

    try {
      const biz = await getBusinessCredentials(businessId);
      if (!biz) {
        return res.status(404).json({ success: false, error: 'Business not found — register business first' });
      }

      const account = await createConnectedAccount(businessId, email);
      const link = await createAccountLink(account.id, returnUrl, refreshUrl);

      return res.json({
        success: true,
        accountId: account.id,
        onboardingUrl: link.url,
      });
    } catch (e) {
      console.error(`[Route /stripe/connect] Error: ${e.message}`);
      return res.status(500).json({ success: false, error: 'Failed to create Stripe connected account' });
    }
  }
);

// POST /api/stripe/create-payment-intent
router.post(
  '/create-payment-intent',
  [
    body('businessId').isString().notEmpty().withMessage('businessId is required'),
    body('amount').isInt({ min: 1 }).withMessage('Amount must be a positive integer'),
    body('currency').isString().isLength({ min: 3, max: 3 }).withMessage('Currency must be a 3-letter code'),
    body('description').optional().isString().isLength({ max: 100 }),
    body('customerPhone').optional().isString(),
    body('customerEmail').optional().isEmail(),
  ],
  async (req, res) => {
    const err = validationErrors(req, res);
    if (err) return;

    const { businessId, amount, currency, description, customerPhone, customerEmail } = req.body;

    try {
      const biz = await getBusinessCredentials(businessId);
      if (!biz) {
        return res.status(404).json({ success: false, error: 'Business not found' });
      }
      if (!biz.stripeAccountId) {
        return res.status(400).json({ success: false, error: 'Business has not connected a Stripe account' });
      }
      if (!biz.stripeOnboardingComplete) {
        return res.status(400).json({ success: false, error: 'Business Stripe onboarding is not complete' });
      }

      const intent = await createPaymentIntent(
        parseInt(amount, 10),
        currency,
        biz.stripeAccountId,
        {
          businessId,
          customerPhone: customerPhone || '',
          customerEmail: customerEmail || '',
          description: description || '',
        }
      );

      await recordStripeIntent({
        intentId: intent.id,
        businessId,
        amountMinor: parseInt(amount, 10),
        currency,
        stripeAccountId: biz.stripeAccountId,
        ghlLocationId: biz.ghlLocationId || null,
        customerPhone,
        customerEmail,
        description,
      });

      await auditEvent(businessId, 'card_payment_initiated', {
        paymentIntentId: intent.id,
        method: 'card',
        amount: parseInt(amount, 10),
        currency: currency.toLowerCase(),
        phone: customerPhone ? maskPhone(String(customerPhone)) : null,
      }, { success: true });

      return res.json({
        success: true,
        clientSecret: intent.client_secret,
        paymentIntentId: intent.id,
      });
    } catch (e) {
      console.error(`[Route /stripe/create-payment-intent] Error: ${e.message}`);
      return res.status(500).json({ success: false, error: 'Failed to create payment intent' });
    }
  }
);

// POST /api/stripe/webhook
// req.rawBody is populated by the verify function in server.js — must be set before express.json parses
router.post('/webhook', async (req, res) => {
  const sig = req.headers['stripe-signature'];

  if (!sig) {
    return res.status(400).json({ error: 'Missing stripe-signature header' });
  }

  if (!req.rawBody) {
    console.error('[Stripe Webhook] req.rawBody missing — check server.js express.json verify config');
    return res.status(400).json({ error: 'Raw body unavailable for signature verification' });
  }

  let event;
  try {
    event = constructWebhookEvent(req.rawBody, sig);
  } catch (err) {
    console.error(`[Stripe Webhook] Signature verification failed: ${err.message}`);
    return res.status(400).json({ error: 'Webhook signature verification failed' });
  }

  // Acknowledge immediately — Stripe retries if we don't respond within 30s
  res.status(200).json({ received: true });

  setImmediate(async () => {
    try {
      if (event.type === 'payment_intent.succeeded') {
        const intent = event.data.object;
        const { businessId, customerPhone } = intent.metadata;

        // Stripe resends webhooks: only the first delivery records and syncs.
        if (!(await recordStripeSuccess(intent))) {
          console.log(`[Stripe Webhook] payment_intent.succeeded: ${intent.id} already recorded`);
          return;
        }

        await auditEvent(businessId, 'card_payment_succeeded', {
          paymentIntentId: intent.id,
          method: 'card',
          amount: intent.amount,
          currency: intent.currency,
        }, { success: true });

        console.log(`[Stripe Webhook] payment_intent.succeeded: ${intent.id} ${intent.amount} ${intent.currency}`);

        const receiptTo = intent.metadata?.customerEmail || intent.receipt_email || null;
        if (businessId && receiptTo) {
          try {
            const biz = await getBusinessCredentials(businessId);
            if (biz) {
              await sendPaymentReceiptEmail({
                biz, to: receiptTo,
                amountPaid: fromMinor(intent.amount_received ?? intent.amount, intent.currency),
                currency: String(intent.currency || 'kes').toUpperCase(),
                receiptNumber: intent.id, paymentMethod: 'Card (Stripe)',
                description: intent.metadata?.description || null,
              });
            }
          } catch (mailErr) {
            console.error(`[Stripe Webhook] Receipt email failed (non-fatal): ${mailErr.message}`);
          }
        }

        if (businessId && customerPhone) {
          const biz = await getBusinessCredentials(businessId);
          if (biz?.ghlLocationId) {
            const contactId = await findOrCreateContact({
              phone: customerPhone,
              locationId: biz.ghlLocationId,
            });

            if (contactId) {
              await db.update('transactions', { id: intent.id }, { ghlContactId: contactId }, { returning: null });

              await updateContactPayment({
                contactId,
                amount: fromMinor(intent.amount_received ?? intent.amount, intent.currency),
                accountRef: intent.id,
                receiptNumber: intent.id,
                locationId: biz.ghlLocationId,
                method: 'card',
              });

              await createContactNote({
                contactId,
                body: `Card payment received\nAmount: ${intent.currency.toUpperCase()} ${fromMinor(intent.amount_received ?? intent.amount, intent.currency)}\nPayment Intent: ${intent.id}\nDate: ${new Date().toISOString()}`,
              });
            }
          }
        }
      } else if (event.type === 'payment_intent.payment_failed') {
        const intent = event.data.object;
        const { businessId } = intent.metadata;
        const failureMessage = intent.last_payment_error?.message || 'Payment failed';

        await recordStripeFailure(intent, failureMessage);

        await auditEvent(businessId, 'card_payment_failed', {
          paymentIntentId: intent.id,
          method: 'card',
          amount: intent.amount,
          currency: intent.currency,
          failureMessage,
        }, { success: false });

        console.log(`[Stripe Webhook] payment_intent.payment_failed: ${intent.id} — ${failureMessage}`);
      } else {
        console.log(`[Stripe Webhook] Unhandled event type: ${event.type}`);
      }
    } catch (e) {
      console.error(`[Stripe Webhook] Async processing error: ${e.message}`);
    }
  });
});

module.exports = router;
