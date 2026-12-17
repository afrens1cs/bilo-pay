const axios = require('axios');

// Email is sent via the Brevo HTTP API (port 443) — Railway blocks outbound SMTP,
// but HTTPS works. Set BREVO_API_KEY and a verified BREVO_SENDER_EMAIL.
const BREVO_API_KEY    = process.env.BREVO_API_KEY;
const BREVO_SENDER_EMAIL = process.env.BREVO_SENDER_EMAIL || process.env.GMAIL_USER;

// Parse a Nodemailer-style `from` (`"Name" <email>` or `email`) into name/email.
function parseFrom(from) {
  const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(from || '');
  if (m) return { name: m[1].trim() || undefined, email: m[2].trim() };
  return { name: undefined, email: (from || BREVO_SENDER_EMAIL || '').trim() };
}

// Drop-in replacement for transporter.sendMail — same { from, replyTo, to,
// subject, html, text, attachments } shape, delivered over HTTPS via Brevo.
class EmailNotConfiguredError extends Error {
  constructor() { super('Email sending isn’t configured (BREVO_API_KEY missing)'); this.code = 'email_not_configured'; }
}

const emailEnabled = () => !!BREVO_API_KEY && !!BREVO_SENDER_EMAIL;

async function sendMail({ from, replyTo, to, subject, html, text, attachments, headers }) {
  if (!emailEnabled()) throw new EmailNotConfiguredError();
  if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(to).trim())) throw new Error(`Invalid recipient email: ${to || '(none)'}`);
  to = String(to).trim();
  const parsed = parseFrom(from);
  const payload = {
    sender:  { email: BREVO_SENDER_EMAIL, name: parsed.name || 'BiloPay' },
    to:      [{ email: to }],
    subject,
    htmlContent: html,
  };
  if (text) payload.textContent = text;   // plain-text part
  if (headers) payload.headers = headers;
  if (replyTo) {
    payload.replyTo = { email: typeof replyTo === 'string' ? replyTo : replyTo.email };
  }
  if (attachments && attachments.length) {
    payload.attachment = attachments.map((a) => ({
      name:    a.filename,
      content: (Buffer.isBuffer(a.content) ? a.content : Buffer.from(a.content)).toString('base64'),
    }));
  }
  try {
    await axios.post('https://api.brevo.com/v3/smtp/email', payload, {
      headers: { 'api-key': BREVO_API_KEY, 'Content-Type': 'application/json', accept: 'application/json' },
      timeout: 20000,
    });
  } catch (e) {
    // Surface Brevo's own reason (unverified sender, bad address, quota...).
    const why = e.response?.data?.message || e.response?.data?.code || e.message;
    throw new Error(`Brevo rejected email to ${to}: ${why}`);
  }
}

function formatKES(amount) {
  return `KES ${Number(amount).toLocaleString('en-KE')}`;
}

// ── Templates ─────────────────────────────────────────────────────────────────
// React Email templates in backend/emails/, compiled to emails/dist/index.cjs by
// `npm run build:emails` (runs automatically before start/dev/test and on deploy).
// Loaded lazily so a missing build fails one email (callers treat that as
// non-fatal), never the whole server.
const TEMPLATES_PATH = require('path').join(__dirname, '..', '..', 'emails', 'dist', 'index.cjs');
let templates;
function T() {
  if (!templates) templates = require(TEMPLATES_PATH);
  return templates;
}

async function renderTemplate(name, props) {
  const t = T();
  return t.renderEmail(t.templates[name], props);   // { html, text }
}

// Logo comes from the same server as the email's links (APP_BASE_URL).
function logoUrlFor(linkUrl) {
  let base = process.env.APP_BASE_URL;
  try { if (linkUrl) base = new URL(linkUrl).origin; } catch { /* keep APP_BASE_URL */ }
  return T().assetUrl(base, 'assets/bilopay-mark@2x.png') || undefined;
}

// The "For" line: student names (schools), else the invoice's reference.
function studentsOf(invoice) {
  return (invoice.students || []).map((s) => s.studentName).filter(Boolean).join(', ') || invoice.reference || '';
}
// Labelled like the PDF: "Student(s)" when the invoice names students.
function forLabelOf(invoice) {
  if (invoice.forLabel) return invoice.forLabel;
  return (invoice.students || []).some((s) => s && s.studentName) ? 'Student(s)' : 'For';
}

// Fee lines only; discounts, credits and payments go in the template's summary.
function itemsOf(invoice) {
  return (invoice.lineItems || []).map((i) => ({ description: i.description, amount: Number(i.amount) || 0 }));
}

// Amount breakdown shared by the invoice and receipt emails.
function amountsOf(invoice) {
  const subtotal = Number(invoice.totalAmount);
  return {
    subtotal:    Number.isFinite(subtotal) && subtotal > 0 ? subtotal : null,
    discount:    Number(invoice.discountApplied) || 0,
    credit:      Number(invoice.creditApplied) || 0,
    creditNotes: Number(invoice.creditedAmount) || 0,
  };
}

// How to pay without the link: the Paybill (account = fixed account number,
// else the student's full name) or the Till.
function payDetailsOf(biz, invoice) {
  const number = String(biz?.shortcode || '').trim();
  if (!number) return null;
  if (biz.accountType === 'till') return { method: 'till', number };
  const student = (invoice?.students || []).map((x) => x && String(x.studentName || '').trim()).find(Boolean);
  return { method: 'paybill', number, account: biz.accountNumber || student || 'Student’s full name' };
}

// "Paybill 4122761 · Acc. Amani Mwangi" — where an M-Pesa payment went.
function paidToOf(biz, accountRef) {
  const number = String(biz?.shortcode || '').trim();
  if (!number) return null;
  if (biz.accountType === 'till') return `Till ${number}`;
  return accountRef ? `Paybill ${number} · Acc. ${accountRef}` : `Paybill ${number}`;
}

// Stored phones are pre-masked ("********5678"); show the last 4 only.
function maskedPhone(phone) {
  const last4 = String(phone || '').replace(/\D/g, '').slice(-4);
  return last4.length === 4 ? `••••${last4}` : null;
}

function validDate(v) {
  const d = v && typeof v.toDate === 'function' ? v.toDate() : (v ? new Date(v) : null);
  return d instanceof Date && !Number.isNaN(d.getTime()) ? d : null;
}

// ── Invoice email ─────────────────────────────────────────────────────────────

async function sendInvoiceEmail({ biz, invoice, paymentUrl, pdfBuffer, updated = false }) {
  if (!emailEnabled()) throw new EmailNotConfiguredError();
  const { html, text } = await renderTemplate('invoice', {
    businessName:    biz.name || 'Your School',
    businessAddress: biz.address,
    businessPhone:   biz.phone,
    invoiceNo:       invoice.invoiceNumber,
    amountDue:       invoice.amountDue,
    currency:        invoice.currency || 'KES',
    issueDate:       validDate(invoice.issueDate ? `${invoice.issueDate}T09:00:00Z` : null) || validDate(invoice.createdAt) || new Date(),
    dueDate:         invoice.dueDate || null,
    billedTo:        { name: invoice.parentName, email: invoice.parentEmail, phone: invoice.parentPhone },
    forLabel:        forLabelOf(invoice),
    forValue:        studentsOf(invoice),
    items:           itemsOf(invoice),
    ...amountsOf(invoice),
    amountPaid:      Number(invoice.amountPaid) || 0,
    balanceDue:      Math.max(0, (Number(invoice.amountDue) || 0) - (Number(invoice.amountPaid) || 0)),
    pay:             payDetailsOf(biz, invoice),
    partialPayments: !!(invoice.partialPaymentAllowed || biz.allowPartialPayments),
    minimumPayment:  invoice.minimumPayment || biz.minimumPartialPayment || null,
    payUrl:          paymentUrl,
    kraPin:          biz.kraPin,
    logoUrl:         logoUrlFor(paymentUrl),
    updated,
  });
  const mail = {
    from:    `"${biz.name} via BiloPay" <${process.env.GMAIL_USER}>`,
    replyTo: biz.replyToEmail || biz.email || process.env.GMAIL_USER,
    to:      invoice.parentEmail,
    subject: `${updated ? 'Updated invoice' : 'Invoice'} ${invoice.invoiceNumber} — ${formatKES(invoice.amountDue).replace(/ /g, ' ')} due from ${biz.name}`,
    html,
    text,
  };
  if (pdfBuffer) {
    mail.attachments = [{
      filename:    `Invoice-${invoice.invoiceNumber}.pdf`,
      content:     pdfBuffer,
      contentType: 'application/pdf',
    }];
  }
  await sendMail(mail);
  console.log(`[Email] Invoice ${invoice.invoiceNumber} sent to ${invoice.parentEmail}${pdfBuffer ? ' (with PDF)' : ''}`);
}

// ── Receipt email ─────────────────────────────────────────────────────────────

async function sendReceiptEmail({ biz, invoice, amountPaid, receiptNumber, receiptUrl, paymentMethod = 'M-Pesa', paidAt = new Date(), referenceLabel, to = null, payerPhone = null, accountRef = null }) {
  const recipient = to || invoice.parentEmail;
  if (!emailEnabled()) throw new EmailNotConfiguredError();
  const { html, text } = await renderTemplate('receipt', {
    businessName:       biz.name || 'Your School',
    businessAddress:    biz.address,
    businessPhone:      biz.phone,
    amount:             amountPaid,
    currency:           invoice.currency || 'KES',
    paidAt,
    mpesaReceiptNo:     receiptNumber,
    referenceLabel,
    invoiceNo:          invoice.invoiceNumber,
    paidBy:             invoice.parentName,
    forLabel:           forLabelOf(invoice),
    forValue:           studentsOf(invoice),
    paymentMethod,
    totalInvoiceAmount: invoice.amountDue,
    items:              itemsOf(invoice),
    ...amountsOf(invoice),
    totalPaid:          Number(invoice.amountPaid) || 0,
    balanceDue:         Math.max(0, (invoice.amountDue || 0) - (invoice.amountPaid || 0)),
    payerPhone:         maskedPhone(payerPhone),
    paidTo:             /m-?pesa/i.test(paymentMethod) ? paidToOf(biz, accountRef) : null,
    kraPin:             biz.kraPin,
    receiptUrl,
    logoUrl:            logoUrlFor(receiptUrl),
  });
  await sendMail({
    from:    `"${biz.name} via BiloPay" <${process.env.GMAIL_USER}>`,
    replyTo: biz.replyToEmail || biz.email || process.env.GMAIL_USER,
    to:      recipient,
    subject: `Payment confirmed — ${formatKES(amountPaid).replace(/ /g, ' ')} received · Receipt ${receiptNumber}`,
    html,
    text,
  });
  console.log(`[Email] Receipt ${receiptNumber} sent to ${recipient}`);
}

// ── Receipt for a payment with no invoice ─────────────────────────────────────
// Payment-page, card and Stripe payments carry the payer's email but no
// invoice; they get the same receipt without the invoice details.
async function sendPaymentReceiptEmail({ biz, to, payerName = null, amountPaid, currency = 'KES', receiptNumber, paymentMethod = 'M-Pesa', description = null, paidAt = new Date(), referenceLabel, studentName = null, payerPhone = null, accountRef = null }) {
  if (!emailEnabled()) throw new EmailNotConfiguredError();
  const { html, text } = await renderTemplate('receipt', {
    businessName:    biz.name || 'Your School',
    businessAddress: biz.address,
    businessPhone:   biz.phone,
    amount:          amountPaid,
    currency,
    paidAt,
    mpesaReceiptNo:  receiptNumber,
    referenceLabel,
    paidBy:          payerName,
    forLabel:        'Student',
    forValue:        studentName || null,
    description,
    paymentMethod,
    payerPhone:      maskedPhone(payerPhone),
    paidTo:          /m-?pesa/i.test(paymentMethod) ? paidToOf(biz, accountRef) : null,
    kraPin:          biz.kraPin,
    logoUrl:         logoUrlFor(process.env.APP_BASE_URL),
  });
  const money = currency === 'KES' ? formatKES(amountPaid) : `${currency} ${Number(amountPaid).toLocaleString('en-KE')}`;
  await sendMail({
    from:    `"${biz.name} via BiloPay" <${process.env.GMAIL_USER}>`,
    replyTo: biz.replyToEmail || biz.email || process.env.GMAIL_USER,
    to,
    subject: `Payment confirmed — ${money.replace(/ /g, ' ')} received · Receipt ${receiptNumber}`,
    html,
    text,
  });
  console.log(`[Email] Receipt ${receiptNumber} (no invoice) sent to ${to}`);
}

// ── Reminder email ────────────────────────────────────────────────────────────

async function sendReminderEmail({ biz, invoice, paymentUrl, reminder, diffDays, unsubscribeUrl = null }) {
  if (!emailEnabled()) {
    console.warn('[Email] Email sending isn’t configured — skipping reminder');
    return { skipped: true };
  }
  const bizName   = biz.name || 'Your School';
  const isOverdue = diffDays < 0;
  const absDays   = Math.abs(diffDays);
  const subject   = isOverdue
    ? `[${bizName}] Payment overdue — Invoice ${invoice.invoiceNumber}`
    : diffDays === 0
      ? `[${bizName}] Invoice ${invoice.invoiceNumber} is due today`
      : `[${bizName}] Friendly reminder — Invoice ${invoice.invoiceNumber} due in ${absDays} day${absDays === 1 ? '' : 's'}`;

  const { html, text } = await renderTemplate('reminder', {
    businessName: bizName,
    invoiceNo:    invoice.invoiceNumber,
    billedTo:     invoice.parentName,
    balance:      (invoice.amountDue || 0) - (invoice.amountPaid || 0),
    currency:     invoice.currency || 'KES',
    dueDate:      invoice.dueDate || null,
    diffDays,
    payUrl:       paymentUrl,
    logoUrl:      logoUrlFor(paymentUrl),
    unsubscribeUrl,
  });
  await sendMail({
    from:    `"${bizName} via BiloPay" <${process.env.GMAIL_USER}>`,
    replyTo: biz.replyToEmail || biz.email || process.env.GMAIL_USER,
    to:      invoice.parentEmail,
    subject,
    html,
    text,
    ...(unsubscribeUrl ? { headers: { 'List-Unsubscribe': `<${unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } } : {}),
  });
  console.log(`[Email] Reminder (${reminder.name}) sent to ${invoice.parentEmail} for ${invoice.invoiceNumber}`);
}

// ── Credit note email ─────────────────────────────────────────────────────────

async function sendCreditNoteEmail({ biz, invoice, creditNote }) {
  if (!emailEnabled()) throw new EmailNotConfiguredError();
  const bizName = biz?.name || 'Your School';
  const { html, text } = await renderTemplate('creditNote', {
    businessName:    bizName,
    parentName:      invoice.parentName,
    creditNoteNo:    creditNote.creditNoteNumber,
    amount:          creditNote.amount,
    invoiceNo:       invoice.invoiceNumber,
    reason:          creditNote.reason,
    cancelled:       invoice.status === 'cancelled',
    newBalance:      Math.max(0, (invoice.amountDue || 0) - (invoice.amountPaid || 0)),
    excess:          creditNote.excess || 0,
    excessTreatment: creditNote.excessTreatment,
    currency:        invoice.currency || 'KES',
    logoUrl:         logoUrlFor(process.env.APP_BASE_URL),
  });

  await sendMail({
    from:    `"${bizName} via BiloPay" <${process.env.GMAIL_USER}>`,
    replyTo: biz?.replyToEmail || biz?.email || process.env.GMAIL_USER,
    to:      invoice.parentEmail,
    subject: `Credit note ${creditNote.creditNoteNumber} — ${formatKES(creditNote.amount)} on invoice ${invoice.invoiceNumber}`,
    html,
    text,
  });
  console.log(`[Email] Credit note ${creditNote.creditNoteNumber} sent to ${invoice.parentEmail}`);
}

module.exports = { payDetailsOf, paidToOf, maskedPhone, sendMail, sendInvoiceEmail, sendReceiptEmail, sendPaymentReceiptEmail, sendReminderEmail, sendCreditNoteEmail, emailEnabled, EmailNotConfiguredError };
