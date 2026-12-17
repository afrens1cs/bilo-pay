const express = require('express');
const { submitOrder, getTransactionStatus, makeMerchantRef, parseInvoiceId } = require('../services/pesapal');
const { getInvoice, markInvoicePaid, checkPaymentAmount } = require('../services/invoices');
const { getBusinessCredentials }            = require('../services/daraja');
const { sendReceiptEmail, sendPaymentReceiptEmail } = require('../services/email');
const { syncQB } = require('../services/qbSync');
const { cardPaymentsAllowed } = require('../lib/paymentMethods');
const { receiptDocId } = require('../lib/money');
const { recordPesapalOrder, recordPesapalOutcome } = require('../services/pesapalPayments');
const { cleanStudentName, invoiceStudents } = require('../lib/studentName');

const router   = express.Router();
const BASE_URL = process.env.APP_BASE_URL || 'http://localhost:3001';

function pesapalErr(e) {
  return e?.response?.data?.message
    || e?.response?.data?.error?.message
    || e?.message
    || e?.code
    || String(e);
}

// ── Shared: verify and record a completed payment ─────────────────────────────

async function processPayment(merchantRef, trackingId) {
  const invoiceId = parseInvoiceId(merchantRef);

  // Every outcome lands in `transactions` first (generic payments included),
  // whatever happens to the invoice below.
  const status = await getTransactionStatus(trackingId);
  const { outcome, changed, row } = await recordPesapalOutcome({ trackingId, merchantRef, invoiceId, status });

  if (outcome !== 'success') {
    // status_code: 0=INVALID (no completed payment on Pesapal's side), 2=FAILED, 3=REVERSED.
    // Log the full picture so we can tell an abandoned checkout from a real failure.
    console.log(
      `[Pesapal] Transaction ${trackingId} not completed — ` +
      `status="${status.payment_status_description}" code=${status.status_code} ` +
      `method="${status.payment_method || '-'}" amount=${status.amount} ` +
      `desc="${status.description || ''}" msg="${status.message || ''}"`
    );
    return;
  }

  if (!invoiceId) {
    console.log(`[Pesapal] Generic payment recorded — ${trackingId} merchantRef=${merchantRef}`);
    // Receipt to the payer, once (IPN and the browser callback both get here).
    if (changed && row?.customerEmail) {
      try {
        const biz = await getBusinessCredentials(row.businessId);
        if (biz) {
          await sendPaymentReceiptEmail({
            biz, to: row.customerEmail, payerName: row.customerName || null,
            amountPaid: Number(status.amount), currency: status.currency || 'KES',
            receiptNumber: `PSP-${status.confirmation_code || trackingId}`,
            paymentMethod: 'Card / bank transfer (Pesapal)', description: row.accountRef || null,
            studentName: row.studentName || null,
          });
        }
      } catch (e) { console.error(`[Pesapal] Receipt email failed: ${pesapalErr(e)}`); }
    }
    return;
  }

  const invoice = await getInvoice(invoiceId);
  if (!invoice) { console.error(`[Pesapal] Invoice ${invoiceId} not found`); return; }
  if (invoice.status === 'paid') {
    console.log(`[Pesapal] Invoice ${invoice.invoiceNumber} already paid — skipping`);
    return;
  }

  const amountPaid    = Number(status.amount);
  const receiptNumber = `PSP-${status.confirmation_code || trackingId}`;
  // IPN and the browser callback both land here for the same payment; the
  // receipt-keyed ledger in markInvoicePaid makes only the first one count.
  const updated       = await markInvoicePaid({
    invoiceId, amountPaid, receiptNumber, method: 'pesapal', ledgerKey: `pesapal_${trackingId}`,
  });
  if (updated.duplicate) return;
  console.log(`[Pesapal] Marked ${invoice.invoiceNumber} ${updated.status} — ${receiptNumber}`);

  const biz = await getBusinessCredentials(invoice.businessId);
  if (biz) {
    try {
      await sendReceiptEmail({
        biz,
        invoice:  { ...invoice, amountPaid: updated.amountPaid, status: updated.status },
        amountPaid,
        receiptNumber,
        receiptUrl: `${BASE_URL}/api/invoices/${invoiceId}/receipt`,
        paymentMethod: 'Card / bank transfer (Pesapal)',
      });
    } catch (e) { console.error(`[Pesapal] Receipt email failed: ${pesapalErr(e)}`); }

    // Record in QuickBooks (retried if QB fails)
    if (invoice.parentEmail) {
      await syncQB('payment', {
        businessId:    invoice.businessId,
        invoiceId:     invoice.id,
        email:         invoice.parentEmail,
        name:          invoice.parentName || null,
        amount:        amountPaid,
        currency:      invoice.currency || 'KES',
        receiptNumber,
        paymentMethod: 'Card/Bank Transfer (Pesapal)',
        mark:          { table: 'invoice_payments', invoiceId, id: receiptDocId(`pesapal_${trackingId}`) },
      });
    }
  }
}

// ── POST /api/pesapal/initiate ────────────────────────────────────────────────

router.post('/initiate', async (req, res) => {
  const { businessId, invoiceId, amount, description, parentName, parentEmail, parentPhone } = req.body;
  let studentName = cleanStudentName(typeof req.body.studentName === 'string' ? req.body.studentName : '') || null;

  if (!businessId || !amount) {
    return res.status(400).json({ success: false, error: 'businessId and amount are required' });
  }

  try {
    // Server-side gate: hiding the card tab on the pay page is not enough.
    const biz = await getBusinessCredentials(businessId);
    if (!biz || !biz.isActive) return res.status(404).json({ success: false, error: 'Business not found' });
    if (!cardPaymentsAllowed(biz)) {
      return res.status(403).json({ success: false, error: 'Card payments are not available for this school. Please pay with M-Pesa.' });
    }

    if (invoiceId) {
      const invoice = await getInvoice(invoiceId);
      if (!invoice || invoice.businessId !== businessId) {
        return res.status(404).json({ success: false, error: 'Invoice not found' });
      }
      const problem = checkPaymentAmount(invoice, biz, Number(amount));
      if (problem) return res.status(400).json({ success: false, error: problem });
      studentName = invoiceStudents(invoice) || studentName;
    }

    const merchantRef = makeMerchantRef(invoiceId, businessId);
    const result = await submitOrder({
      merchantRef,
      amount,
      description:  description || 'Payment',
      callbackUrl: `${BASE_URL}/api/pesapal/callback`,
      ipnUrl:      `${BASE_URL}/api/pesapal/ipn`,
      parentName,
      parentEmail,
      parentPhone,
    });

    // Saved before the customer is sent to Pesapal, so every checkout is on record.
    await recordPesapalOrder({
      trackingId: result.orderTrackingId, merchantRef, businessId, invoiceId,
      amount, description, parentName, parentEmail, parentPhone, studentName,
    });

    return res.json({ success: true, redirectUrl: result.redirectUrl, orderTrackingId: result.orderTrackingId });
  } catch (e) {
    console.error(`[Pesapal] Initiate error: ${pesapalErr(e)}`);
    return res.status(500).json({ success: false, error: 'Failed to initiate payment. Please try M-Pesa instead.' });
  }
});

// ── GET /api/pesapal/ipn — Pesapal sends this after payment (GET, not POST) ───

router.get('/ipn', async (req, res) => {
  const { orderTrackingId, orderMerchantReference, orderNotificationType } = req.query;

  // Pesapal requires this exact echo response
  res.json({ orderNotificationType, orderTrackingId, orderMerchantReference, status: '200' });

  if (orderTrackingId && orderMerchantReference) {
    (async () => {
      try { await processPayment(orderMerchantReference, orderTrackingId); }
      catch (e) { console.error(`[Pesapal] IPN error: ${pesapalErr(e)}`); }
    })();
  }
});

// ── GET /api/pesapal/callback — browser lands here after Pesapal checkout ─────
// Do NOT call getTransactionStatus here — it times out on sandbox and blocks the page.
// The IPN handles actual payment verification. This page just acknowledges the attempt.

router.get('/callback', (req, res) => {
  const { OrderTrackingId, OrderMerchantReference } = req.query;

  // Best-effort background processing (IPN is the authoritative source)
  if (OrderTrackingId && OrderMerchantReference) {
    (async () => {
      try { await processPayment(OrderMerchantReference, OrderTrackingId); }
      catch (e) { console.log(`[Pesapal] Callback background process: ${pesapalErr(e)}`); }
    })();
  }

  const invoiceId = parseInvoiceId(OrderMerchantReference || '');
  const receiptUrl = invoiceId ? `${BASE_URL}/api/invoices/${invoiceId}/receipt` : null;

  res.setHeader('Content-Type', 'text/html');
  res.send(buildCallbackPage({ invoiceId, receiptUrl, OrderTrackingId }));
});

// ── Callback HTML ─────────────────────────────────────────────────────────────

function buildCallbackPage({ invoiceId, receiptUrl, OrderTrackingId }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1.0">
  <title>Payment Processing</title>
  <script src="https://cdn.tailwindcss.com"></script>
</head>
<body class="min-h-screen bg-gradient-to-br from-green-50 to-gray-100 flex items-center justify-center p-4">
  <div class="bg-white rounded-2xl shadow-xl max-w-sm w-full p-8 text-center">

    <div id="icon-processing" class="flex justify-center mb-5">
      <div class="w-16 h-16 rounded-full bg-green-50 flex items-center justify-center">
        <div class="animate-spin rounded-full h-9 w-9 border-4 border-green-200 border-t-green-600"></div>
      </div>
    </div>
    <div id="icon-done" class="hidden justify-center mb-5">
      <svg class="w-16 h-16 text-green-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"/>
      </svg>
    </div>

    <h1 id="title" class="text-2xl font-bold text-gray-900 mb-2">Confirming payment…</h1>
    <p id="subtitle" class="text-gray-500 text-sm mb-6">Please wait while we verify your payment.</p>

    <div id="actions" class="hidden space-y-3">
      ${receiptUrl ? `<a href="${receiptUrl}" id="receipt-btn"
        class="block w-full bg-green-600 hover:bg-green-700 text-white font-bold py-3 rounded-xl transition-colors">
        View Receipt
      </a>` : ''}
      <button onclick="window.history.back()"
        class="block w-full border border-gray-200 text-gray-600 py-3 rounded-xl hover:bg-gray-50 transition-colors text-sm font-medium">
        Go Back
      </button>
    </div>

    <p class="text-xs text-gray-300 mt-6">Secured by <strong class="text-gray-400">BiloPay</strong> · Pesapal</p>
  </div>

  <script>
    // Poll our backend to see if the invoice has been marked paid
    ${invoiceId ? `
    let tries = 0;
    const timer = setInterval(async () => {
      tries++;
      if (tries > 15) {
        clearInterval(timer);
        document.getElementById('title').textContent = 'Payment submitted';
        document.getElementById('subtitle').textContent = 'Your payment is being processed. You will receive a receipt by email shortly.';
        document.getElementById('icon-processing').classList.add('hidden');
        document.getElementById('icon-done').classList.remove('hidden');
        document.getElementById('actions').classList.remove('hidden');
        return;
      }
      try {
        const r = await fetch('/api/invoices/${invoiceId}');
        const d = await r.json();
        if (d.success && (d.status === 'paid' || d.status === 'partial')) {
          clearInterval(timer);
          document.getElementById('title').textContent = 'Payment received!';
          document.getElementById('subtitle').textContent = 'Your receipt has been sent to your email.';
          document.getElementById('icon-processing').classList.add('hidden');
          document.getElementById('icon-done').classList.remove('hidden');
          document.getElementById('actions').classList.remove('hidden');
        }
      } catch {}
    }, 2000);
    ` : `
    // No invoice — just show done after a moment
    setTimeout(() => {
      document.getElementById('title').textContent = 'Payment submitted';
      document.getElementById('subtitle').textContent = 'Your payment is being processed.';
      document.getElementById('icon-processing').classList.add('hidden');
      document.getElementById('icon-done').classList.remove('hidden');
      document.getElementById('actions').classList.remove('hidden');
    }, 3000);
    `}
  </script>
</body>
</html>`;
}

module.exports = router;
