const express = require('express');
const { audit, actorFrom } = require('../services/audit');
const { integrationOrUserAuth } = require('../middleware/integrationAuth');
const { body, validationResult } = require('express-validator');
const db = require('../config/db');
const { createInvoice, updateInvoice, deleteInvoice, getInvoice, paymentRules } = require('../services/invoices');
const { issueCreditNote, applyFamilyCredit, loadAdjustments } = require('../services/adjustments');
const { sendInvoiceEmail, sendCreditNoteEmail, emailEnabled } = require('../services/email');
const { generateInvoicePdf } = require('../services/pdf');
const { getBusinessCredentials } = require('../services/daraja');
const { syncQB } = require('../services/qbSync');
const { verifyUserToken } = require('../middleware/auth');
const { queryRateLimit } = require('../middleware/rateLimiter');
const { validateInvoiceDraft, sendChannels } = require('../lib/invoiceInput');
const { deliverInvoice } = require('../services/invoiceDelivery');
const { touchCustomer } = require('../services/customers');
const { remindNow, RemindError } = require('../services/reminders');
const csvImport = require('../services/csvImport');

const router = express.Router();

const BASE_URL = process.env.APP_BASE_URL || 'http://localhost:3001';

function validationErrors(req, res) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ success: false, errors: errors.array() });
  return null;
}

function escHtml(str) {
  return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function formatKES(amount) {
  return `KES ${Number(amount).toLocaleString('en-KE')}`;
}

// ── POST /api/invoices/create ─────────────────────────────────────────────────

// Dashboard callers (sign-in token) send a draft that is validated and totalled
// here: the client's totals are ignored. School systems (API key) keep the
// original contract (totalAmount/amountDue from the caller, email required).
const legacyCreateChecks = [
  body('businessId').isString().notEmpty(),
  body('parentName').isString().notEmpty(),
  body('parentEmail').isEmail(),
  body('totalAmount').isNumeric(),
  body('lineItems').isArray({ min: 1 }),
];

router.post('/create', integrationOrUserAuth, async (req, res) => {
  const fromDashboard = !!req.user && !req.integration;
  let payload = req.body;
  if (fromDashboard) {
    const { value, errors } = validateInvoiceDraft(req.body);
    if (errors) {
      return res.status(400).json({ success: false, error: Object.values(errors)[0], fieldErrors: errors });
    }
    payload = { ...value, source: 'dashboard' };
  } else {
    await Promise.all(legacyCreateChecks.map((c) => c.run(req)));
    if (validationErrors(req, res)) return;
  }
  const businessId = req.body.businessId || req.user?.uid;

  try {
    const biz = await getBusinessCredentials(businessId);
    if (!biz || !biz.isActive) {
      return res.status(404).json({ success: false, error: 'Business not found' });
    }

    const created = await createInvoice({ businessId, payload });
    // Family credit (e.g. fees carried over from a deferral) settles part of it.
    const creditApplied = await applyFamilyCredit(created.id);
    const invoice = creditApplied ? await getInvoice(created.id) : created;
    if (creditApplied) touchCustomer(invoice);

    // Dashboard: "Send now" by email and/or SMS (default: email). API: email, as before.
    const channels = fromDashboard ? sendChannels(req.body.send, invoice) : { email: true, sms: false };
    const via = [channels.email && 'email', channels.sms && 'SMS'].filter(Boolean).join(' and ');

    // Respond immediately — email/SMS + PDF + QuickBooks run in the background
    res.json({
      success: true,
      invoiceId:     invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      amountDue:     invoice.amountDue,
      customerId:    invoice.customerId || null,
      creditApplied,
      sentVia:       channels,
      message: via ? `Invoice ${invoice.invoiceNumber} created and sent by ${via}` : `Invoice ${invoice.invoiceNumber} created. It wasn’t sent`,
    });

    audit(businessId, 'invoice.created', { actor: actorFrom(req), req, target: { invoiceId: invoice.id, invoiceNumber: invoice.invoiceNumber }, meta: { amountDue: invoice.amountDue, sentVia: channels } });
    deliverInvoice(biz, invoice, channels).catch((e) => console.error(`[Invoice] Delivery failed for ${invoice.invoiceNumber}: ${e.message}`));

  } catch (e) {
    console.error(`[Route /invoices/create] ${e.message}`);
    return res.status(500).json({ success: false, error: 'Failed to create invoice' });
  }
});

// ── Bulk invoices from CSV (dashboard) ───────────────────────────────────────
// Preview validates every row and creates nothing; commit re-validates the
// same file on the server and creates the valid rows. Commit is idempotent per
// importId: re-sending it (double click, retry) never creates a row twice.


router.post('/import/preview', verifyUserToken, async (req, res) => {
  try {
    const result = csvImport.previewImport(req.body?.csv);
    return res.json({ success: true, ...result });
  } catch (e) {
    if (e instanceof csvImport.ImportError) return res.status(400).json({ success: false, error: e.message });
    console.error(`[Route /invoices/import/preview] ${e.message}`);
    return res.status(500).json({ success: false, error: 'Couldn’t read that file' });
  }
});

router.post('/import/commit', verifyUserToken, async (req, res) => {
  try {
    const biz = await getBusinessCredentials(req.user.uid);
    if (!biz?.isActive) return res.status(403).json({ success: false, error: 'Your business isn’t active' });
    const result = await csvImport.commitImport({
      biz, businessId: req.user.uid, importId: req.body?.importId, csv: req.body?.csv,
      send: req.body?.send, actor: actorFrom(req), req,
    });
    return res.json({ success: true, ...result });
  } catch (e) {
    if (e instanceof csvImport.ImportError) return res.status(e.status || 400).json({ success: false, error: e.message });
    console.error(`[Route /invoices/import/commit] ${e.message}`);
    return res.status(500).json({ success: false, error: 'The import stopped part-way. Run it again: rows already created are skipped.' });
  }
});

// ── POST /api/invoices/:invoiceId/remind — "Remind now" (email or SMS) ───────

router.post('/:invoiceId/remind', verifyUserToken, async (req, res) => {
  const channel = req.body?.channel;
  try {
    const r = await remindNow({ businessId: req.user.uid, invoiceId: req.params.invoiceId, channel, actor: actorFrom(req), req });
    return res.json({ success: true, message: `Reminder sent by ${r.channel === 'sms' ? 'SMS' : 'email'}` });
  } catch (e) {
    if (e instanceof RemindError) return res.status(e.status).json({ success: false, error: e.message });
    console.error(`[Route /invoices/:id/remind] ${e.message}`);
    return res.status(500).json({ success: false, error: 'Couldn’t send the reminder' });
  }
});

// ── POST /api/invoices/:invoiceId/resend — resend email (signed in) ────────

router.post('/:invoiceId/resend', verifyUserToken, async (req, res) => {
  const { invoiceId } = req.params;
  try {
    const invoice = await getInvoice(invoiceId);
    if (!invoice) return res.status(404).json({ success: false, error: 'Invoice not found' });
    if (invoice.businessId !== req.user.uid) return res.status(403).json({ success: false, error: 'Forbidden' });

    const biz = await getBusinessCredentials(invoice.businessId);
    if (!biz) return res.status(404).json({ success: false, error: 'Business not found' });

    if (!invoice.parentEmail) return res.status(409).json({ success: false, error: 'This invoice has no email address. Add one, then resend.' });
    if (!emailEnabled()) return res.status(503).json({ success: false, error: 'Email sending isn’t configured on the server.' });

    // Respond immediately, send in background
    res.json({ success: true, message: `Invoice resent to ${invoice.parentEmail}` });

    const paymentUrl = buildPaymentUrl(invoice.businessId, invoice);
    const layout = biz.invoiceLayout || 'modern';
    (async () => {
      let pdfBuffer = null;
      try { pdfBuffer = await generateInvoicePdf({ biz, invoice, paymentUrl, layout }); } catch {}
      try {
        await sendInvoiceEmail({ biz, invoice, paymentUrl, pdfBuffer });
        console.log(`[Invoice] Resent ${invoice.invoiceNumber} to ${invoice.parentEmail}`);
        audit(invoice.businessId, 'invoice.resent', { actor: actorFrom(req), req, target: { invoiceId: invoice.id, invoiceNumber: invoice.invoiceNumber } });
      } catch (mailErr) {
        console.error(`[Invoice] Resend email failed for ${invoice.invoiceNumber}: ${mailErr.message}`);
      }
    })();
  } catch (e) {
    console.error(`[Route /invoices/:id/resend] ${e.message}`);
    return res.status(500).json({ success: false, error: 'Failed to resend invoice' });
  }
});

// ── PATCH /api/invoices/:invoiceId — edit invoice fields ─────────────────────
// Dashboard (sign-in token): owner may edit their invoice.
// Acuemevo (webhook secret): must send the invoice's businessId, and may only
// edit an invoice with no payment yet — e.g. the parent enrolled in another
// class before paying, so the same invoice is revised instead of issuing a new
// one. A changed invoice is re-emailed to the parent (opt out: sendEmail=false).

router.patch(
  '/:invoiceId',
  integrationOrUserAuth,
  [
    body('parentName').optional().isString().notEmpty(),
    body('parentEmail').optional({ values: 'falsy' }).isEmail(),
    body('reference').optional({ values: 'null' }).isString().isLength({ max: 80 }),
    body('issueDate').optional({ values: 'falsy' }).matches(/^\d{4}-\d{2}-\d{2}$/),
    body('lineItems').optional().isArray({ min: 1 }),
    body('lineItems.*.amount').optional().isNumeric(),
  ],
  async (req, res) => {
    const err = validationErrors(req, res);
    if (err) return;

    const { invoiceId } = req.params;
    const viaWebhook = !req.user;
    try {
      const invoice = await getInvoice(invoiceId);
      if (!invoice) return res.status(404).json({ success: false, error: 'Invoice not found' });

      const owner = viaWebhook ? req.body.businessId : req.user.uid;
      if (invoice.businessId !== owner) return res.status(403).json({ success: false, error: 'Forbidden' });

      if (invoice.status === 'cancelled') {
        return res.status(409).json({ success: false, error: 'Invoice is cancelled', status: invoice.status });
      }

      if (viaWebhook && (invoice.status === 'paid' || Number(invoice.amountPaid) > 0)) {
        return res.status(409).json({
          success: false,
          error: 'Invoice already has a payment — create a new invoice for additional charges',
          status: invoice.status,
          amountPaid: invoice.amountPaid,
        });
      }

      // Once money has moved against an invoice (a payment or a credit note), its
      // charges are fixed: changes go through a credit note (less) or a debit
      // note (more), so the books keep the original and every adjustment.
      if (Array.isArray(req.body.lineItems)) {
        if (Number(invoice.amountPaid) > 0 || Number(invoice.creditedAmount) > 0) {
          return res.status(409).json({
            success: false,
            error: 'This invoice has a payment or credit note — issue a credit note to reduce it, or a debit note for extra charges',
          });
        }
        const newTotal = req.body.lineItems.reduce((s, i) => s + Number(i.amount), 0)
          - Number(req.body.discountApplied ?? invoice.discountApplied ?? 0);
        if (newTotal < Number(invoice.creditApplied || 0)) {
          return res.status(400).json({
            success: false,
            error: `New total (${formatKES(newTotal)}) is less than the family credit already applied (${formatKES(invoice.creditApplied)})`,
          });
        }
      }

      const updates = await updateInvoice(invoiceId, {
        ...req.body,
        _currentDiscount: invoice.discountApplied,
        _currentCredits:  Number(invoice.creditedAmount || 0) + Number(invoice.creditApplied || 0),
      });
      const updated = { ...invoice, ...updates };

      console.log(`[Invoice] Updated ${invoice.invoiceNumber} by ${viaWebhook ? 'webhook' : req.user.uid}`);
      audit(invoice.businessId, 'invoice.updated', { actor: actorFrom(req), req, target: { invoiceId: invoice.id, invoiceNumber: invoice.invoiceNumber }, meta: { fields: Object.keys(req.body || {}).filter((k) => k !== 'businessId') } });
      res.json({
        success:       true,
        invoiceId,
        invoiceNumber: invoice.invoiceNumber,
        totalAmount:   updated.totalAmount,
        amountDue:     updated.amountDue,
      });

      // Fire-and-forget: keep QuickBooks in step, and re-send the invoice.
      const qbChanged = ['lineItems', 'parentEmail', 'parentName', 'dueDate'].some((k) => k in req.body);
      const sendEmail = req.body.sendEmail ?? viaWebhook;
      (async () => {
        if (qbChanged) await syncQB('update', { invoiceId });
        if (sendEmail && updated.parentEmail) {
          try {
            const biz = await getBusinessCredentials(invoice.businessId);
            const paymentUrl = buildPaymentUrl(invoice.businessId, updated);
            let pdfBuffer = null;
            try { pdfBuffer = await generateInvoicePdf({ biz, invoice: updated, paymentUrl, layout: biz.invoiceLayout || 'modern' }); } catch {}
            await sendInvoiceEmail({ biz, invoice: updated, paymentUrl, pdfBuffer, updated: true });
          } catch (mailErr) {
            console.error(`[Invoice] Updated-invoice email failed for ${invoice.invoiceNumber}: ${mailErr.message}`);
          }
        }
      })();
    } catch (e) {
      console.error(`[Route PATCH /invoices/:id] ${e.message}`);
      return res.status(500).json({ success: false, error: 'Failed to update invoice' });
    }
  }
);

// ── DELETE /api/invoices/:invoiceId — delete invoice (signed in) ──────────

router.delete('/:invoiceId', verifyUserToken, async (req, res) => {
  const { invoiceId } = req.params;
  try {
    const invoice = await getInvoice(invoiceId);
    if (!invoice) return res.status(404).json({ success: false, error: 'Invoice not found' });
    if (invoice.businessId !== req.user.uid) return res.status(403).json({ success: false, error: 'Forbidden' });
    // A payment is linked to it (in BiloPay and QuickBooks) — keep the record.
    if (invoice.status === 'paid' || Number(invoice.amountPaid) > 0) {
      return res.status(400).json({ success: false, error: 'Cannot delete an invoice that has a payment — cancel it with a credit note instead' });
    }
    if (Number(invoice.creditApplied) > 0 || Number(invoice.creditedAmount) > 0) {
      return res.status(400).json({ success: false, error: 'This invoice has credits on it — cancel it with a credit note instead' });
    }

    await deleteInvoice(invoiceId);
    console.log(`[Invoice] Deleted ${invoice.invoiceNumber} by ${req.user.uid}`);
    audit(invoice.businessId, 'invoice.deleted', { actor: actorFrom(req), req, target: { invoiceId: invoice.id, invoiceNumber: invoice.invoiceNumber } });
    res.json({ success: true });

    // Void the QuickBooks copy so it stops showing as owed (keeps the audit trail).
    if (invoice.qbInvoiceId) {
      syncQB('void', { businessId: invoice.businessId, qbInvoiceId: invoice.qbInvoiceId });
    }
  } catch (e) {
    console.error(`[Route DELETE /invoices/:id] ${e.message}`);
    return res.status(500).json({ success: false, error: 'Failed to delete invoice' });
  }
});

// ── POST /api/invoices/:invoiceId/credit-note — reduce or cancel an invoice ───
// Body: { amount, reason, excessTreatment?: 'credit' | 'refund', businessId? }
// Clears the unpaid balance first; any part beyond it releases money already
// paid, which becomes family credit (default) or is marked refunded. Crediting
// the full value cancels the invoice. Dashboard (owner) or Acuemevo (secret +
// businessId).

router.post(
  '/:invoiceId/credit-note',
  integrationOrUserAuth,
  [
    body('amount').isFloat({ gt: 0 }),
    body('reason').isString().trim().notEmpty().isLength({ max: 200 }),
    body('excessTreatment').optional().isIn(['credit', 'refund']),
  ],
  async (req, res) => {
    const err = validationErrors(req, res);
    if (err) return;

    const { invoiceId } = req.params;
    try {
      const invoice = await getInvoice(invoiceId);
      if (!invoice) return res.status(404).json({ success: false, error: 'Invoice not found' });
      const owner = req.user ? req.user.uid : req.body.businessId;
      if (invoice.businessId !== owner) return res.status(403).json({ success: false, error: 'Forbidden' });

      const { creditNote, invoice: updated } = await issueCreditNote({
        invoiceId,
        amount:          Number(req.body.amount),
        reason:          req.body.reason.trim(),
        excessTreatment: req.body.excessTreatment || 'credit',
        createdBy:       req.user ? req.user.uid : 'webhook',
      });
      touchCustomer(invoice);
      audit(invoice.businessId, 'invoice.credit_note', { actor: actorFrom(req), req, target: { invoiceId: invoice.id, invoiceNumber: invoice.invoiceNumber, creditNoteNumber: creditNote.creditNoteNumber }, meta: { amount: creditNote.amount, excessTreatment: creditNote.excessTreatment || null } });
      console.log(`[Invoice] ${creditNote.creditNoteNumber} on ${invoice.invoiceNumber}: KES ${creditNote.amount} (applied ${creditNote.applied}, ${creditNote.excessTreatment || 'no'} excess ${creditNote.excess})`);

      res.json({
        success:          true,
        creditNoteId:     creditNote.id,
        creditNoteNumber: creditNote.creditNoteNumber,
        amount:           creditNote.amount,
        appliedToInvoice: creditNote.applied,
        excess:           creditNote.excess,
        excessTreatment:  creditNote.excessTreatment,
        invoiceStatus:    updated.status,
        amountDue:        updated.amountDue,
      });

      (async () => {
        await syncQB('creditNote', { creditNoteId: creditNote.id, businessId: invoice.businessId });
        if (invoice.parentEmail) {
          try {
            const biz = await getBusinessCredentials(invoice.businessId);
            await sendCreditNoteEmail({ biz, invoice: updated, creditNote });
          } catch (mailErr) {
            console.error(`[Invoice] Credit note email failed for ${creditNote.creditNoteNumber}: ${mailErr.message}`);
          }
        }
      })();
    } catch (e) {
      if (e.status) return res.status(e.status).json({ success: false, error: e.message });
      console.error(`[Route /invoices/:id/credit-note] ${e.message}`);
      return res.status(500).json({ success: false, error: 'Failed to issue credit note' });
    }
  }
);

// ── POST /api/invoices/:invoiceId/debit-note — extra charges on an invoice ────
// Body: { lineItems, reason?, dueDate?, businessId? }. Issues a new invoice for
// the extra charges, linked to the original (which stays as it was).

router.post(
  '/:invoiceId/debit-note',
  integrationOrUserAuth,
  [
    body('lineItems').isArray({ min: 1 }),
    body('lineItems.*.description').isString().notEmpty(),
    body('lineItems.*.amount').isFloat({ gt: 0 }),
    body('reason').optional().isString().isLength({ max: 200 }),
  ],
  async (req, res) => {
    const err = validationErrors(req, res);
    if (err) return;

    const { invoiceId } = req.params;
    try {
      const original = await getInvoice(invoiceId);
      if (!original) return res.status(404).json({ success: false, error: 'Invoice not found' });
      const owner = req.user ? req.user.uid : req.body.businessId;
      if (original.businessId !== owner) return res.status(403).json({ success: false, error: 'Forbidden' });

      const biz = await getBusinessCredentials(original.businessId);
      const lineItems = req.body.lineItems.map((l) => ({ description: l.description, amount: Number(l.amount) }));
      const total = lineItems.reduce((s, l) => s + l.amount, 0);

      const created = await createInvoice({
        businessId: original.businessId,
        payload: {
          parentName:  original.parentName,
          parentEmail: original.parentEmail,
          parentPhone: original.parentPhone,
          students:    original.students,
          acuemevoRef: original.acuemevoRef,
          currency:    original.currency,
          partialPaymentAllowed: original.partialPaymentAllowed,
          minimumPayment:        original.minimumPayment,
          lineItems,
          totalAmount: total,
          dueDate:     req.body.dueDate || original.dueDate || null,
          invoiceType: 'debit_note',
          relatedInvoiceId:     original.id,
          relatedInvoiceNumber: original.invoiceNumber,
        },
      });
      const creditApplied = await applyFamilyCredit(created.id);
      const invoice = creditApplied ? await getInvoice(created.id) : created;
      // The link back is the new invoice's related_invoice_id (set by createInvoice);
      // loadAdjustments() lists it as one of the original's debitNotes.
      audit(original.businessId, 'invoice.debit_note', { actor: actorFrom(req), req, target: { invoiceId: original.id, newInvoiceId: invoice.id, invoiceNumber: invoice.invoiceNumber }, meta: { amount: total } });
      console.log(`[Invoice] Debit note ${invoice.invoiceNumber} on ${original.invoiceNumber}: KES ${total}${req.body.reason ? ` — ${req.body.reason}` : ''}`);

      res.json({ success: true, invoiceId: invoice.id, invoiceNumber: invoice.invoiceNumber, amountDue: invoice.amountDue, creditApplied });
      deliverNewInvoice(biz, invoice);
    } catch (e) {
      console.error(`[Route /invoices/:id/debit-note] ${e.message}`);
      return res.status(500).json({ success: false, error: 'Failed to issue debit note' });
    }
  }
);

// ── GET /api/invoices/:invoiceId/pdf — the invoice as a PDF (public) ──────────
// Same document the parent gets by email; its "Pay Now" button links to /pay.

router.get('/:invoiceId/pdf', queryRateLimit, async (req, res) => {
  try {
    const invoice = await getInvoice(req.params.invoiceId);
    if (!invoice) return res.status(404).send('<h1>Invoice not found</h1>');
    const biz = await getBusinessCredentials(invoice.businessId);
    const pdf = await generateInvoicePdf({
      biz, invoice, paymentUrl: buildPaymentUrl(invoice.businessId, invoice), layout: biz?.invoiceLayout || 'modern',
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="Invoice-${invoice.invoiceNumber}.pdf"`);
    return res.send(pdf);
  } catch (e) {
    console.error(`[Route /invoices/:id/pdf] ${e.message}`);
    return res.status(500).send('<h1>Could not generate the invoice</h1>');
  }
});

// ── GET /api/invoices/:invoiceId/receipt — printable HTML receipt page ─────────

router.get('/:invoiceId/receipt', queryRateLimit, async (req, res) => {
  const { invoiceId } = req.params;
  try {
    const invoice = await getInvoice(invoiceId);
    if (!invoice) return res.status(404).send('<h1>Receipt not found</h1>');
    // A payment confirmed by the M-Pesa status check has no receipt number until the callback arrives.
    if (!invoice.receiptNumber && !(Number(invoice.amountPaid) > 0)) return res.status(404).send('<h1>No payment recorded for this invoice yet</h1>');

    const biz      = await getBusinessCredentials(invoice.businessId);
    const bizName  = biz?.name  || 'BiloPay';
    const address  = biz?.address || '';
    const kraPin   = biz?.kraPin || '';
    const phone    = biz?.phone  || '';
    const students = (invoice.students || []).map((s) => s.studentName).filter(Boolean);
    const balance  = (invoice.amountDue || 0) - (invoice.amountPaid || 0);
    const fullyPaid = balance <= 0;

    const paidDate = invoice.paidAt
      ? (invoice.paidAt.toDate ? invoice.paidAt.toDate() : new Date(invoice.paidAt))
          .toLocaleDateString('en-KE', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })
      : new Date().toLocaleDateString('en-KE', { day: 'numeric', month: 'long', year: 'numeric' });

    const lineItemsHtml = (invoice.lineItems || []).map((item) => `
      <tr>
        <td class="item-desc">${escHtml(item.description)}</td>
        <td class="item-amount">${formatKES(item.amount)}</td>
      </tr>`).join('');

    // Every payment towards the invoice, and where the latest M-Pesa one came from.
    const [payments, lastStk] = await Promise.all([
      db.query('select receipt_number, amount, method, created_at from invoice_payments where invoice_id = $1 order by created_at', [invoiceId]).catch(() => []),
      db.one(`select phone, account_ref from transactions where invoice_id = $1 and status = 'success' and source = 'stk_push' order by completed_at desc nulls last, created_at desc limit 1`, [invoiceId]).catch(() => null),
    ]);
    const methodLabel = (m) => ({ mpesa: 'M-Pesa', pesapal: 'Card / bank (Pesapal)', stripe: 'Card', manual: 'Recorded by school', cash: 'Cash', bank: 'Bank' }[m] || (m ? String(m) : 'Payment'));
    const fmtDay = (d) => (d ? new Date(d).toLocaleDateString('en-KE', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Nairobi' }) : '');
    const paymentsHtml = payments.map((pmt) => `
      <tr>
        <td class="item-desc">${escHtml(fmtDay(pmt.createdAt))} · ${escHtml(methodLabel(pmt.method))}${pmt.receiptNumber ? ` · <span style="font-family:monospace">${escHtml(pmt.receiptNumber)}</span>` : ''}</td>
        <td class="item-amount">${formatKES(pmt.amount)}</td>
      </tr>`).join('');
    const subtotal = Number(invoice.totalAmount) || 0;
    const adjustments = [
      ['Discount', Number(invoice.discountApplied) || 0],
      ['Credit applied', Number(invoice.creditApplied) || 0],
      ['Credit notes', Number(invoice.creditedAmount) || 0],
    ].filter(([, v]) => v > 0);
    const summaryHtml = [
      adjustments.length && subtotal > 0 ? `<tr><td class="item-desc">Subtotal</td><td class="item-amount">${formatKES(subtotal)}</td></tr>` : '',
      ...adjustments.map(([k, v]) => `<tr><td class="item-desc">${k}</td><td class="item-amount" style="color:#16a34a">−${formatKES(v)}</td></tr>`),
      `<tr class="sum"><td class="item-desc">Total invoice amount</td><td class="item-amount">${formatKES(invoice.amountDue)}</td></tr>`,
      `<tr><td class="item-desc">Total paid</td><td class="item-amount" style="color:#16a34a">−${formatKES(invoice.amountPaid)}</td></tr>`,
      `<tr class="sum"><td class="item-desc">Balance due</td><td class="item-amount" style="color:${fullyPaid ? '#16a34a' : '#d97706'}">${formatKES(Math.max(0, balance))}</td></tr>`,
    ].join('');
    const last4 = String(lastStk?.phone || '').replace(/\D/g, '').slice(-4);
    const paidTo = biz?.shortcode
      ? (biz.accountType === 'till' ? `Till ${biz.shortcode}` : `Paybill ${biz.shortcode}${lastStk?.accountRef ? ` · Acc. ${lastStk.accountRef}` : ''}`)
      : '';

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1.0">
  <title>Receipt ${escHtml(invoice.receiptNumber || invoice.invoiceNumber)}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; background: #f4f6f9; padding: 24px 16px; color: #111827; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .card { max-width: 480px; margin: 0 auto; background: #fff; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 24px rgba(0,0,0,0.08); }

    .header { background: #111827; padding: 28px 32px; text-align: center; }
    .header .label { font-size: 10px; text-transform: uppercase; letter-spacing: 0.12em; color: #6b7280; font-weight: 600; }
    .header h1 { color: #fff; font-size: 20px; font-weight: 700; margin-top: 6px; }
    .header .sub { color: #6b7280; font-size: 12px; margin-top: 4px; }

    .stamp-section { padding: 28px 32px; text-align: center; border-bottom: 1px solid #f0f0f0; }
    .stamp { display: inline-block; border: 3px solid ${fullyPaid ? '#16a34a' : '#d97706'}; border-radius: 8px; padding: 6px 20px; transform: rotate(-3deg); margin-bottom: 16px; }
    .stamp span { font-size: 22px; font-weight: 900; color: ${fullyPaid ? '#16a34a' : '#d97706'}; letter-spacing: 0.1em; }
    .amount { font-size: 40px; font-weight: 800; color: #111827; }
    .paid-date { color: #9ca3af; font-size: 13px; margin-top: 6px; }

    .details { padding: 24px 32px; }
    .row { display: flex; justify-content: space-between; align-items: flex-start; padding: 10px 0; border-bottom: 1px solid #f9fafb; font-size: 13px; }
    .row:last-child { border-bottom: none; }
    .row .key { color: #6b7280; }
    .row .val { color: #111827; font-weight: 600; text-align: right; font-family: monospace; max-width: 60%; word-break: break-word; }

    .breakdown { background: #f9fafb; margin: 0 32px 24px; border-radius: 10px; overflow: hidden; }
    .breakdown-title { padding: 12px 16px; font-size: 10px; text-transform: uppercase; letter-spacing: 0.08em; color: #9ca3af; font-weight: 600; border-bottom: 1px solid #f0f0f0; }
    .breakdown table { width: 100%; border-collapse: collapse; }
    .breakdown td { padding: 10px 16px; font-size: 13px; }
    .item-desc { color: #374151; }
    .item-amount { text-align: right; color: #111827; font-weight: 600; white-space: nowrap; }
    .breakdown tr.sum td { border-top: 1px solid #e5e7eb; font-weight: 700; }

    .balance-warning { margin: 0 32px 24px; background: #fffbeb; border: 1px solid #fde68a; border-radius: 10px; padding: 12px 16px; font-size: 13px; color: #92400e; }

    .footer { background: #f9fafb; padding: 16px 32px; text-align: center; border-top: 1px solid #f0f0f0; font-size: 11px; color: #9ca3af; }
    .footer p + p { margin-top: 4px; }

    @media print {
      body { background: #fff; padding: 0; }
      .card { box-shadow: none; border-radius: 0; max-width: 100%; }
      .no-print { display: none !important; }
    }
  </style>
</head>
<body>

<div class="no-print" style="max-width:480px;margin:0 auto 16px;display:flex;justify-content:flex-end;gap:8px">
  <button onclick="window.print()" style="background:#111827;color:#fff;border:none;padding:8px 20px;border-radius:8px;font-size:13px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;gap:6px"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>Print / Save PDF</button>
</div>

<div class="card">

  <div class="header">
    <p class="label">Official Payment Receipt</p>
    <h1>${escHtml(bizName)}</h1>
    ${address ? `<p class="sub">${escHtml(address)}</p>` : ''}
    ${phone   ? `<p class="sub">${escHtml(phone)}</p>` : ''}
  </div>

  <div class="stamp-section">
    <div class="stamp"><span>${fullyPaid ? 'PAID IN FULL' : 'PARTIAL PAYMENT'}</span></div>
    <div class="amount">${formatKES(invoice.amountPaid)}</div>
    <div class="paid-date">${paidDate}</div>
  </div>

  <div class="details">
    <div class="row"><span class="key">M-Pesa Receipt No.</span><span class="val">${escHtml(invoice.receiptNumber || 'Confirmed, number to follow')}</span></div>
    <div class="row"><span class="key">Invoice No.</span><span class="val">${escHtml(invoice.invoiceNumber)}</span></div>
    ${students.length > 0 ? `<div class="row"><span class="key">Student(s)</span><span class="val" style="font-family:inherit">${students.map(escHtml).join(', ')}</span></div>` : ''}
    <div class="row"><span class="key">Parent / guardian</span><span class="val" style="font-family:inherit">${escHtml(invoice.parentName || '—')}</span></div>
    ${invoice.parentPhone ? `<div class="row"><span class="key">Parent phone</span><span class="val">${escHtml(invoice.parentPhone)}</span></div>` : ''}
    <div class="row"><span class="key">Payment method</span><span class="val" style="font-family:inherit">${escHtml(payments.length ? [...new Set(payments.map((x) => methodLabel(x.method)))].join(', ') : 'M-Pesa')}</span></div>
    ${paidTo ? `<div class="row"><span class="key">Paid to</span><span class="val" style="font-family:inherit">${escHtml(paidTo)}</span></div>` : ''}
    ${last4.length === 4 ? `<div class="row"><span class="key">Paid from</span><span class="val">••••${escHtml(last4)}</span></div>` : ''}
    <div class="row"><span class="key">Total invoice amount</span><span class="val" style="font-family:inherit">${formatKES(invoice.amountDue)}</span></div>
    <div class="row"><span class="key">Total paid</span><span class="val" style="font-family:inherit">${formatKES(invoice.amountPaid)}</span></div>
    ${Number(invoice.refundedAmount) > 0 ? `<div class="row"><span class="key">Refunded</span><span class="val" style="font-family:inherit">−${formatKES(invoice.refundedAmount)}</span></div>` : ''}
    <div class="row"><span class="key" style="color:${fullyPaid ? '#16a34a' : '#d97706'}">Balance due</span><span class="val" style="color:${fullyPaid ? '#16a34a' : '#d97706'};font-family:inherit">${formatKES(Math.max(0, balance))}</span></div>
  </div>

  <div class="breakdown">
    <div class="breakdown-title">Fee breakdown</div>
    <table><tbody>${lineItemsHtml}${summaryHtml}</tbody></table>
    ${paymentsHtml ? `<div class="breakdown-title" style="margin-top:18px">Payments received</div><table><tbody>${paymentsHtml}</tbody></table>` : ''}
  </div>

  ${!fullyPaid ? `<div class="balance-warning">⚠️ A balance of <strong>${formatKES(balance)}</strong> remains unpaid. Please settle before the due date.</div>` : ''}

  <div class="footer">
    ${kraPin ? `<p>KRA PIN: ${escHtml(kraPin)}</p>` : ''}
    <p>This receipt was generated by BiloPay on behalf of ${escHtml(bizName)}.</p>
    <p>Keep this receipt as proof of payment.</p>
  </div>

</div>
</body>
</html>`;

    res.setHeader('Content-Type', 'text/html');
    return res.send(html);
  } catch (e) {
    console.error(`[Route /invoices/:id/receipt] ${e.message}`);
    return res.status(500).send('<h1>Error generating receipt</h1>');
  }
});

// ── GET /api/invoices/:invoiceId — public, payment page ───────────────────────

router.get('/:invoiceId', queryRateLimit, async (req, res) => {
  const { invoiceId } = req.params;
  try {
    const invoice = await getInvoice(invoiceId);
    if (!invoice) return res.status(404).json({ success: false, error: 'Invoice not found' });
    const biz   = await getBusinessCredentials(invoice.businessId);
    const rules = paymentRules(invoice, biz);

    return res.json({
      success:               true,
      invoiceNumber:         invoice.invoiceNumber,
      parentName:            invoice.parentName,
      parentEmail:           invoice.parentEmail,
      parentPhone:           invoice.parentPhone,
      students:              invoice.students,
      lineItems:             invoice.lineItems,
      amountDue:             invoice.amountDue,
      amountPaid:            invoice.amountPaid,
      currency:              invoice.currency,
      partialPaymentAllowed: rules.partialAllowed,
      minimumPayment:        rules.partialAllowed ? rules.minimum : null,
      balance:               rules.balance,
      payable:               rules.payable,
      dueDate:               invoice.dueDate,
      status:                invoice.status,
      discountApplied:       invoice.discountApplied,
      creditApplied:         invoice.creditApplied || 0,
      creditedAmount:        invoice.creditedAmount || 0,
    });
  } catch (e) {
    console.error(`[Route /invoices/:id] ${e.message}`);
    return res.status(500).json({ success: false, error: 'Failed to fetch invoice' });
  }
});

// ── GET /api/invoices — authenticated list ────────────────────────────────────

router.get('/', verifyUserToken, async (req, res) => {
  const businessId = req.user.uid;
  try {
    const rows = await loadAdjustments(await db.query(
      'select * from invoices where business_id = $1 order by created_at desc limit 50', [businessId]));

    const invoices = rows.map((i) => ({
      id:            i.id,
      invoiceNumber: i.invoiceNumber,
      parentName:    i.parentName,
      parentEmail:   i.parentEmail,
      amountDue:     i.amountDue,
      amountPaid:    i.amountPaid,
      status:        i.status,
      createdAt:     i.createdAt,
      dueDate:       i.dueDate,
      creditedAmount:       i.creditedAmount || 0,
      creditApplied:        i.creditApplied || 0,
      creditNotes:          i.creditNotes,
      debitNotes:           i.debitNotes,
      relatedInvoiceNumber: i.relatedInvoiceNumber || null,
      invoiceType:          i.invoiceType || null,
    }));

    return res.json({ success: true, invoices });
  } catch (e) {
    console.error(`[Route /invoices] ${e.message}`);
    return res.status(500).json({ success: false, error: 'Failed to fetch invoices' });
  }
});

// ── Helpers ───────────────────────────────────────────────────────────────────

// Fire-and-forget after a new invoice (debit notes): PDF + email, then QuickBooks.
function deliverNewInvoice(biz, invoice) {
  deliverInvoice(biz, invoice, { email: true, sms: false })
    .catch((e) => console.error(`[Invoice] Delivery failed for ${invoice.invoiceNumber}: ${e.message}`));
}

function buildPaymentUrl(businessId, invoice) {
  const params = new URLSearchParams({
    businessId,
    invoiceId:   invoice.id,
    amount:      invoice.amountDue,
    description: invoice.invoiceNumber,
    email:       invoice.parentEmail || '',
  });
  if (invoice.parentPhone) params.set('phone', invoice.parentPhone);
  return `${BASE_URL}/pay?${params.toString()}`;
}

module.exports = router;
