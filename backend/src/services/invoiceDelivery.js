// Sends a new invoice to the customer by email (with PDF) and/or SMS, then
// syncs QuickBooks. Fire-and-forget: failures are logged and recorded on the
// invoice (`delivery`), never thrown to the caller.

const db = require('../config/db');
const { sendInvoiceEmail } = require('./email');
const { generateInvoicePdf } = require('./pdf');
const { sendSms } = require('./sms');
const { syncQB } = require('./qbSync');
const { payUrl, shortLink } = require('./reminders');
const { toYmd } = require('../lib/dates');

const fmtKes = (n) => `KES ${Math.round(Number(n) || 0).toLocaleString('en-KE')}`;

// Pure: the new-invoice SMS.
function invoiceSmsText({ bizName, invoice }) {
  const due = toYmd(invoice.dueDate);
  const dueTxt = due ? `, due ${new Date(`${due}T09:00:00Z`).toLocaleDateString('en-KE', { day: 'numeric', month: 'short', timeZone: 'UTC' })}` : '';
  return `${String(bizName || 'Your school').slice(0, 30)}: invoice ${invoice.invoiceNumber} for ${fmtKes(invoice.amountDue)}${dueTxt}. Pay by M-Pesa: ${shortLink(invoice.id)}`;
}

async function record(invoiceId, channel, ok, error) {
  const at = new Date().toISOString();
  const entry = ok ? { status: 'sent', at } : { status: 'failed', at, error: String(error || '').slice(0, 200) };
  await db.query(
    `update invoices set delivery = jsonb_set(coalesce(delivery, '{}'::jsonb), array[$2::text], $3::jsonb) where id = $1`,
    [invoiceId, channel, JSON.stringify(entry)],
  ).catch(() => {});
}

// channels: { email: bool, sms: bool }. qb: also create it in QuickBooks.
async function deliverInvoice(biz, invoice, channels = { email: true, sms: false }, { qb = true } = {}) {
  const paymentUrl = payUrl(invoice.businessId, invoice);
  if (channels.email && invoice.parentEmail) {
    let pdfBuffer = null;
    try {
      pdfBuffer = await generateInvoicePdf({ biz, invoice, paymentUrl, layout: biz.invoiceLayout || 'modern' });
    } catch (e) {
      console.error(`[Invoice] PDF generation failed for ${invoice.invoiceNumber}: ${e.message}`);
    }
    try {
      await sendInvoiceEmail({ biz, invoice, paymentUrl, pdfBuffer });
      await record(invoice.id, 'email', true);
    } catch (e) {
      console.error(`[Invoice] Email failed for ${invoice.invoiceNumber}: ${e.message}`);
      await record(invoice.id, 'email', false, e.message);
    }
  }
  if (channels.sms && invoice.parentPhone) {
    try {
      await sendSms({ businessId: invoice.businessId, to: invoice.parentPhone, kind: 'invoice', message: invoiceSmsText({ bizName: biz.name, invoice }) });
      await record(invoice.id, 'sms', true);
    } catch (e) {
      console.error(`[Invoice] SMS failed for ${invoice.invoiceNumber}: ${e.message}`);
      await record(invoice.id, 'sms', false, e.message);
    }
  }
  if (qb) {
    await syncQB('create', { invoiceId: invoice.id });
    if (Number(invoice.creditApplied) > 0) await syncQB('applyCredit', { invoiceId: invoice.id, businessId: invoice.businessId });
  }
}

module.exports = { deliverInvoice, invoiceSmsText };
