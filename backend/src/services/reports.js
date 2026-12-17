// Reports for a date range (Nairobi calendar days, inclusive). All totals are
// computed here with lib/txClassify — the same rules as the dashboard hero
// card — and the exports are built from the same report object, so the
// screen, the CSV, the Excel file and the PDF statement always agree.

const db = require('../config/db');
const { isYmd, nairobiYmd, addDays, diffDays } = require('../lib/dates');
const { summarizeTransactions, statusOf, amountOf, isCounted, toDate } = require('../lib/txClassify');
const { maskPhone } = require('../lib/phone');
const { reasonForKey } = require('../lib/mpesaResultCodes');
const { isArchived } = require('../lib/txArchive');

const MAX_DAYS = 366;
const MAX_ROWS = 10000;

class ReportError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// Pure: validated { from, to } (defaults: the last 30 days).
function parseRange({ from, to } = {}, today = nairobiYmd()) {
  const t = to || today;
  const f = from || addDays(t, -29);
  if (!isYmd(f) || !isYmd(t)) throw new ReportError('Pick valid dates');
  if (f > t) throw new ReportError('The start date must be before the end date');
  if (diffDays(f, t) + 1 > MAX_DAYS) throw new ReportError('Pick a range of one year or less');
  return { from: f, to: t, days: diffDays(f, t) + 1 };
}

// Nairobi midnight as an instant.
const startOf = (ymd) => new Date(`${ymd}T00:00:00+03:00`);

const STATUS_LABEL = { success: 'Paid', pending: 'Pending', failed: 'Failed' };
const SOURCE_LABEL = { stk_push: 'M-Pesa prompt', c2b: 'M-Pesa Paybill/Till', pesapal: 'Card (Pesapal)', stripe: 'Card (Stripe)' };

const dayOf = (d) => (d ? nairobiYmd(d) : null);
const timeOf = (d) => (d ? new Date(d.getTime() + 3 * 3600 * 1000).toISOString().slice(11, 16) : null);

// One business's rows of `table` created in the range, newest first.
// `table` is a fixed name from this file, never user input.
const fetchRange = (table, businessId, from, to) => db.query(
  `select * from ${table} where business_id = $1 and created_at >= $2 and created_at < $3
   order by created_at desc limit $4`,
  [businessId, startOf(from), startOf(addDays(to, 1)), MAX_ROWS + 1]);

async function invoiceNumbers(ids) {
  const unique = [...new Set(ids.filter(Boolean))].slice(0, 1000);
  if (!unique.length) return new Map();
  const rows = await db.query('select id, invoice_number from invoices where id = any($1::text[])', [unique]);
  return new Map(rows.map((r) => [r.id, r.invoiceNumber || null]));
}

// Pure: turns loaded documents into the report (used by tests too).
function buildReport({ range, txns, refunds, invoices, invoiceNo = new Map(), biz = {}, truncated = false }) {
  const counted = txns.filter(isCounted);
  // Refunds recorded in the range, for payments in any period.
  const summary = summarizeTransactions(counted, refunds);
  const live = invoices.filter((i) => i.status !== 'cancelled');
  const invoiced = {
    count: live.length,
    amount: live.reduce((s, i) => s + Math.round(Number(i.amountDue || 0)), 0),
    outstanding: live.reduce((s, i) => s + Math.max(0, Math.round(Number(i.amountDue || 0) - Number(i.amountPaid || 0))), 0),
  };
  const payments = counted.map((t) => {
    const d = toDate(t.createdAt);
    const st = statusOf(t);
    const archived = isArchived(t);
    const label = t.status === 'timed_out' ? 'Timed out' : STATUS_LABEL[st];
    return {
      id: t.id,
      date: dayOf(d), time: timeOf(d),
      receipt: t.receiptNumber || null,
      phone: t.phone ? maskPhone(String(t.phone)) : null, // stored pre-masked; last 4 only
      amount: amountOf(t),
      status: t.status === 'timed_out' ? 'timed_out' : st,
      statusLabel: archived ? `${label} (archived)` : label,
      archived,
      reason: st === 'failed' ? (t.failureLabel || reasonForKey(t.failureReason || 'unknown').label) : null,
      method: SOURCE_LABEL[t.source] || 'Other',
      invoiceId: t.invoiceId || null,
      invoiceNumber: t.invoiceId ? invoiceNo.get(t.invoiceId) || null : null,
      matched: st === 'success' && !!t.invoiceId,
      refunded: Math.round(Number(t.refundedAmount || 0)),
      refundable: st === 'success' ? Math.max(0, amountOf(t) - Math.round(Number(t.refundedAmount || 0))) : 0,
    };
  });
  const refundRows = refunds.map((r) => {
    const d = toDate(r.createdAt);
    return {
      id: r.id, date: dayOf(d), amount: amountOf(r), status: r.status, reason: r.reason, note: r.note || null,
      receipt: r.receiptNumber || null, invoiceNumber: r.invoiceNumber || null, paymentId: r.paymentId,
    };
  });
  return {
    range,
    business: {
      name: biz.name || 'Your business', address: biz.address || null, phone: biz.phone || null, email: biz.email || null,
      kraPin: biz.kraPin || null, accountType: biz.accountType || null, shortcode: biz.shortcode || null,
    },
    summary: { ...summary, invoiced },
    payments,
    refunds: refundRows,
    truncated,
    generatedAt: new Date().toISOString(),
  };
}

async function getReport(businessId, query) {
  const range = parseRange(query);
  const [biz, txns, refunds, invoices] = await Promise.all([
    db.one('select * from businesses where id = $1', [businessId]),
    fetchRange('transactions', businessId, range.from, range.to),
    fetchRange('refunds', businessId, range.from, range.to),
    fetchRange('invoices', businessId, range.from, range.to),
  ]);
  const invoiceNo = await invoiceNumbers(txns.map((t) => t.invoiceId));
  return buildReport({ range, txns: txns.slice(0, MAX_ROWS), refunds, invoices, invoiceNo, biz: biz || {}, truncated: txns.length > MAX_ROWS });
}

module.exports = { getReport, buildReport, parseRange, ReportError, MAX_DAYS, MAX_ROWS };
