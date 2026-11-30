const express = require('express');
const { findBusinessByLocationId } = require('../services/daraja');
const { sendPaymentLink } = require('../services/ghl');
const { config } = require('../config/daraja');

const router = express.Router();

function getAppBaseUrl() {
  try {
    const parsed = new URL(config.callbackUrl);
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return process.env.APP_BASE_URL || '';
  }
}

// POST /api/ghl/webhook — receives GHL invoice events from workflow
router.post('/webhook', (req, res) => {
  res.status(200).json({ received: true });

  setImmediate(async () => {
    try {
      const payload = req.body;

      // GHL puts the custom key-value pairs set in the workflow under customData
      const custom = payload.customData || {};
      const eventType = custom.type || payload.type || payload.event;

      // Only handle invoice sent/created events (also tolerates GHL typo "InvoiceSEnt")
      if (!eventType || !/(invoice.?se?nt|invoice.?creat)/i.test(eventType)) {
        console.warn(`[GHL Webhook] Unhandled event type: "${eventType}" — skipping`);
        return;
      }

      // Location ID is in payload.location.id
      const locationId = payload.location?.id || payload.locationId;

      // Real invoice _id (needed for markInvoicePaid) lives in payload.invoice._id
      const invoiceData = payload.invoice?._data || {};
      const invoiceId = payload.invoice?._id || invoiceData._id;

      // Contact ID from top-level contact_id
      const contactId = payload.contact_id || custom.contact || payload.contactId;

      // Amount
      const amount = invoiceData.amountDue ?? invoiceData.total ?? Number(custom.amount) ?? 0;

      // Invoice display name
      const invoiceName = invoiceData.name || custom.invoiceName || `Invoice ${invoiceData.invoiceNumber || invoiceId}`;

      if (!locationId || !invoiceId) {
        console.warn('[GHL Webhook] Missing locationId or invoiceId — skipping', { eventType, locationId, invoiceId });
        return;
      }

      const business = await findBusinessByLocationId(locationId);
      if (!business) {
        console.warn(`[GHL Webhook] No active business found for locationId=${locationId}`);
        return;
      }

      const baseUrl = getAppBaseUrl();
      const params = new URLSearchParams({
        businessId: business.businessId,
        ghlInvoiceId: invoiceId,
        ...(amount != null && { amount: String(Math.round(amount)) }),
        description: invoiceName.slice(0, 13),
      });
      const paymentUrl = `${baseUrl}/pay?${params.toString()}`;

      console.log(`[GHL Webhook] ${eventType} → invoice=${invoiceId} amount=${amount} contact=${contactId}`);
      console.log(`[GHL Webhook] Payment link: ${paymentUrl}`);

      if (contactId) {
        await sendPaymentLink({ contactId, locationId, paymentUrl, amount });
      } else {
        console.warn(`[GHL Webhook] No contactId — link generated but not sent: ${paymentUrl}`);
      }
    } catch (err) {
      console.error(`[GHL Webhook] Error: ${err.message}`);
    }
  });
});

module.exports = router;
