const express = require('express');
const { cardPaymentsAllowed, pesapalConfigured } = require('../lib/paymentMethods');
const { body, validationResult } = require('express-validator');

const { initiateSTKPush, getBusinessCredentials } = require('../services/daraja');
const { getAccessToken } = require('../services/ghlOAuth');
const { paymentRateLimit, queryRateLimit } = require('../middleware/rateLimiter');
const { getInvoice, checkPaymentAmount } = require('../services/invoices');
const { checkStkLimit } = require('../services/stkRateLimit');
const { linkFor } = require('../services/paymentRetry');
const { getClientIP } = require('../middleware/mpesaSecurity');
const { cleanStudentName, studentNameRequired } = require('../lib/studentName');
const axios = require('axios');

const GHL_BASE = 'https://services.leadconnectorhq.com';

const router = express.Router();

function validationErrors(req, res) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ success: false, errors: errors.array() });
  }
  return null;
}

// GET /api/payment/config/:businessId — public-safe config for the hosted payment page
router.get('/config/:businessId', queryRateLimit, async (req, res) => {
  const { businessId } = req.params;

  try {
    const biz = await getBusinessCredentials(businessId);
    if (!biz || !biz.isActive) {
      return res.status(404).json({ success: false, error: 'Business not found' });
    }

    return res.json({
      success: true,
      businessId,
      businessName:    biz.name    || businessId,
      businessLogoUrl: biz.logoUrl || null,
      currency:        'KES',
      acceptsMpesa:    true,
      acceptsPesapal:  cardPaymentsAllowed(biz),
      // Whether this server can offer cards at all (dashboard shows "coming soon" if not).
      cardPaymentsAvailable: pesapalConfigured(),
      // A Paybill paid to the student's name: the payment link must ask for it.
      studentNameRequired: studentNameRequired(biz),
    });
  } catch (e) {
    console.error(`[Route /payment/config] Error: ${e.message}`);
    return res.status(500).json({ success: false, error: 'Failed to fetch payment config' });
  }
});

// POST /api/payment/initiate — M-Pesa payment
router.post(
  '/initiate',
  paymentRateLimit,
  [
    body('businessId').isString().notEmpty().withMessage('businessId is required'),
    body('amount').isInt({ min: 1, max: 150000 }).withMessage('Amount must be between 1 and 150000'),
    body('description').isString().notEmpty().isLength({ max: 100 }).withMessage('description is required'),
    body('customerPhone').isString().notEmpty().withMessage('customerPhone is required'),
    body('invoiceId').optional({ nullable: true }).isString(),
    body('ghlInvoiceId').optional({ nullable: true }).isString(),
    body('ghlContactId').optional({ nullable: true }).isString(),
    body('customerEmail').optional({ nullable: true }).isEmail().normalizeEmail(),
    body('retryOf').optional({ nullable: true }).isString().isLength({ max: 100 }),
    body('customerName').optional({ nullable: true }).isString().isLength({ max: 120 }).withMessage('Parent name is too long'),
    body('studentName').optional({ nullable: true }).isString().isLength({ max: 120 }).withMessage('Student name is too long'),
  ],
  async (req, res) => {
    const err = validationErrors(req, res);
    if (err) return;

    const { businessId, amount, description, customerPhone, invoiceId, ghlInvoiceId, customerEmail, retryOf } = req.body;
    const studentName = cleanStudentName(req.body.studentName) || null;
    const customerName = cleanStudentName(req.body.customerName) || null; // the parent / payer

    try {
      const biz = await getBusinessCredentials(businessId);
      if (!biz || !biz.isActive) {
        return res.status(404).json({ success: false, error: 'Business not found' });
      }

      // Against a BiloPay invoice: never more than the balance, and only part of
      // it if the business allows partial payments.
      if (invoiceId) {
        const invoice = await getInvoice(invoiceId);
        if (!invoice || invoice.businessId !== businessId) {
          return res.status(404).json({ success: false, error: 'Invoice not found' });
        }
        const problem = checkPaymentAmount(invoice, biz, Number(amount));
        if (problem) return res.status(400).json({ success: false, error: problem });
      } else if (!ghlInvoiceId && studentNameRequired(biz) && !studentName) {
        // Paid to the student's name: without one the school can't tell whose fees these are.
        return res.status(400).json({ success: false, error: 'Enter the student’s full name.' });
      } else if (!ghlInvoiceId && studentNameRequired(biz) && !customerName) {
        return res.status(400).json({ success: false, error: 'Enter the parent’s full name.' });
      }

      const sanitizedRef = description.replace(/[^a-zA-Z0-9]/g, '').slice(0, 12) || businessId.slice(0, 12);

      // 3 prompts per phone / 10 per IP in 10 minutes (after validation, so a
      // typo doesn't use up a parent's attempts).
      const blocked = await checkStkLimit({ phone: customerPhone, ip: getClientIP(req), businessId, route: '/api/payment/initiate' });
      if (blocked) {
        res.setHeader('Retry-After', String(blocked.retryAfterSec));
        return res.status(429).json({ success: false, error: blocked.error, retryAfter: blocked.retryAfterSec });
      }

      // "Try again" on the checkout page links the new attempt to the failed one.
      const link = retryOf ? await linkFor(businessId, retryOf) : null;

      const result = await initiateSTKPush({
        phone: customerPhone,
        amount: parseInt(amount, 10),
        accountRef: sanitizedRef,
        description: description.slice(0, 13),
        businessId,
        ghlLocationId: biz.ghlLocationId,
        invoiceId: invoiceId || null,
        ghlInvoiceId: ghlInvoiceId || null,
        customerEmail: customerEmail || null,
        studentName,
        customerName: invoiceId ? null : customerName,
        retry: link ? { ...link, retriedBy: 'customer' } : null,
      });

      return res.json({
        success: true,
        method: 'mpesa',
        checkoutRequestId: result.checkoutRequestId,
        message: 'Check your phone for the M-Pesa prompt',
      });
    } catch (e) {
      console.error(`[Route /payment/initiate] Error: ${e.message}`);
      if (e.name === 'ValidationError') return res.status(400).json({ success: false, error: 'Enter a valid Safaricom number, like 0712 345 678.' });
      return res.status(500).json({ success: false, error: 'We couldn’t send the M-Pesa prompt. Please try again.' });
    }
  }
);

// GET /api/payment/invoice-info?ghlInvoiceId=xxx&businessId=xxx
// Returns customer email + name for pre-filling the payment form
router.get('/invoice-info', queryRateLimit, async (req, res) => {
  const { ghlInvoiceId, businessId } = req.query;
  if (!ghlInvoiceId || !businessId) {
    return res.status(400).json({ success: false, error: 'ghlInvoiceId and businessId required' });
  }

  try {
    const biz = await getBusinessCredentials(businessId);
    if (!biz?.ghlLocationId) {
      return res.json({ success: true, email: null, name: null });
    }

    const locationId = biz.ghlLocationId;
    const accessToken = await getAccessToken(locationId);

    // Fetch the invoice from GHL
    const invoiceRes = await axios.get(`${GHL_BASE}/invoices/${ghlInvoiceId}`, {
      headers: { Authorization: `Bearer ${accessToken}`, Version: '2021-07-28' },
      params: { altId: locationId, altType: 'location' },
    });

    const invoice = invoiceRes.data?.invoice || invoiceRes.data;
    const contactId = invoice?.contactDetails?.id || invoice?.contact?.id;

    if (!contactId) {
      return res.json({ success: true, email: null, name: null });
    }

    // Fetch the contact to get their email
    const contactRes = await axios.get(`${GHL_BASE}/contacts/${contactId}`, {
      headers: { Authorization: `Bearer ${accessToken}`, Version: '2021-07-28' },
    });

    const contact = contactRes.data?.contact || contactRes.data;
    const email = contact?.email || null;
    const name = [contact?.firstName, contact?.lastName].filter(Boolean).join(' ') || contact?.name || null;

    console.log(`[payment/invoice-info] invoiceId=${ghlInvoiceId} contactId=${contactId} email=${email}`);
    return res.json({ success: true, email, name });
  } catch (e) {
    console.error(`[payment/invoice-info] Error: ${e.message}`);
    return res.json({ success: true, email: null, name: null }); // non-fatal — page still works
  }
});

module.exports = router;
