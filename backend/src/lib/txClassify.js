// How a payment attempt is counted. Shared by the dashboard hero/charts
// (services/dashboardStats) and Reports (services/reports), so their totals
// can't drift apart. Pure.
//
//  - Only status 'success' is collected.
//  - 'duplicate' (a C2B notice for a payment the STK flow already recorded)
//    is never counted or shown.
//  - 'timed_out' counts with failed; unknown statuses count as pending.
//  - Archived failures (lib/txArchive) still count as failed here, so financial
//    reports keep the full history; `failed.archived` says how many were archived.

const { isArchived } = require('./txArchive');

const STATUSES = ['success', 'pending', 'failed'];

const isCounted = (t) => t?.status !== 'duplicate';
const statusOf = (t) => (t.status === 'timed_out' ? 'failed' : STATUSES.includes(t.status) ? t.status : 'pending');
const amountOf = (t) => {
  const n = Number(t?.amount);
  return Number.isFinite(n) ? Math.round(n) : 0; // whole KES
};
// Collected AND linked to an invoice (vs a plain payment-link / Paybill payment).
const isMatched = (t) => statusOf(t) === 'success' && !!t.invoiceId;

function toDate(v) {
  if (!v) return null;
  if (v instanceof Date) return v;
  if (typeof v.toDate === 'function') return v.toDate();
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

// Totals for a set of transactions. `refunds` are this business's refund
// records for those payments; only completed ones reduce the net.
function summarizeTransactions(txns, refunds = []) {
  const rows = txns.filter(isCounted);
  const bucket = () => ({ count: 0, amount: 0 });
  const s = { collected: bucket(), matched: bucket(), unmatched: bucket(), pending: bucket(), failed: { ...bucket(), archived: bucket() }, attempts: rows.length };
  for (const t of rows) {
    const st = statusOf(t);
    const a = amountOf(t);
    if (st === 'success') {
      s.collected.count++; s.collected.amount += a;
      const b = t.invoiceId ? s.matched : s.unmatched;
      b.count++; b.amount += a;
    } else {
      s[st].count++; s[st].amount += a;
      if (st === 'failed' && isArchived(t)) { s.failed.archived.count++; s.failed.archived.amount += a; }
    }
  }
  const live = refunds.filter((r) => r.status !== 'cancelled');
  s.refunded = {
    count: live.filter((r) => r.status === 'completed').length,
    amount: live.filter((r) => r.status === 'completed').reduce((x, r) => x + amountOf(r), 0),
    pendingCount: live.filter((r) => r.status === 'pending').length,
    pendingAmount: live.filter((r) => r.status === 'pending').reduce((x, r) => x + amountOf(r), 0),
  };
  s.net = s.collected.amount - s.refunded.amount;
  return s;
}

module.exports = { STATUSES, isCounted, statusOf, amountOf, isMatched, toDate, summarizeTransactions };
