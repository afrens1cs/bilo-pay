// Loads one business's rows for lib/analytics. Read-only; only the columns the
// calculations need (no phones, no provider payloads). Bounded to ~2 years:
// the longest range is 12 months and projections learn from the past year.
const db = require('../config/db');

const LOOKBACK = "now() - interval '800 days'";

async function loadAnalyticsRows(businessId) {
  const [payments, ledger, refunds, invoices, expenses, terms, schedules] = await Promise.all([
    db.query(`select id, status, source, amount, paid_amount, receipt_number, invoice_id, retry_of, root_checkout_id,
                     archived_at, failure_label, result_desc, created_at, completed_at
                from transactions where business_id = $1 and created_at >= ${LOOKBACK}`, [businessId]),
    db.query(`select p.invoice_id, p.id, p.amount, p.method, p.receipt_number, p.created_at
                from invoice_payments p join invoices i on i.id = p.invoice_id
               where i.business_id = $1 and p.created_at >= ${LOOKBACK}`, [businessId]),
    db.query(`select amount, status, completed_at, updated_at, created_at from refunds
               where business_id = $1 and status = 'completed'`, [businessId]),
    db.query(`select id, status, amount_due, amount_paid, due_date, issue_date, created_at, paid_at, last_payment_at, updated_at
                from invoices where business_id = $1 and (created_at >= ${LOOKBACK} or status in ('sent', 'partial'))`, [businessId]),
    db.query(`select id, amount_cents, category, spent_on, recurrence, recurs_until from expenses
               where business_id = $1 and deleted_at is null`, [businessId]),
    db.query('select name, starts_on, ends_on from school_terms where business_id = $1 order by starts_on', [businessId]),
    db.query(`select template, interval_unit, interval_every, start_date, end_date, due_in_days, active, status, next_run_date
                from recurring_schedules where business_id = $1 and active`, [businessId]),
  ]);
  return { payments, ledger, refunds, invoices, expenses, terms, schedules };
}

module.exports = { loadAnalyticsRows };
