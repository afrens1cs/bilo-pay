// Expenses and school terms. Every query is scoped to the signed-in business:
// an id from another business is "not found", never readable or editable.

const crypto = require('crypto');
const db = require('../config/db');
const { parseCsv } = require('../lib/csv');
const { nairobiYmd } = require('../lib/dates');
const { validateExpense, validateTerms, DEFAULT_CATEGORIES } = require('../lib/expenseInput');
const { audit } = require('./audit');
const { expenseEvents } = require('../lib/analytics');

const MAX_BYTES = 250 * 1024;
const MAX_ROWS = 1000;

class ExpenseError extends Error {
  constructor(message, status = 400, fieldErrors) { super(message); this.status = status; this.fieldErrors = fieldErrors; }
}

// What the dashboard sees of an expense.
const view = (e) => e && ({
  id: e.id, amountCents: Number(e.amountCents), category: e.category, spentOn: ymd(e.spentOn),
  recurrence: e.recurrence, recursUntil: e.recursUntil ? ymd(e.recursUntil) : null, note: e.note || null,
  importId: e.importId || null, createdAt: e.createdAt, updatedAt: e.updatedAt,
});
// pg returns `date` columns as Date at local midnight; the shim/tests may give strings.
function ymd(v) {
  if (!v) return null;
  if (typeof v === 'string') return v.slice(0, 10);
  const d = new Date(v);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

async function listExpenses(businessId, { from = null, to = null, category = null, limit = 50, offset = 0 } = {}) {
  const where = ['business_id = $1', 'deleted_at is null'];
  const params = [businessId];
  if (from) { params.push(from); where.push(`(spent_on >= $${params.length} or (recurrence <> 'none' and (recurs_until is null or recurs_until >= $${params.length})))`); }
  if (to) { params.push(to); where.push(`spent_on <= $${params.length}`); }
  if (category) { params.push(category); where.push(`category = $${params.length}`); }
  const w = where.join(' and ');
  const lim = Math.min(200, Math.max(1, Number(limit) || 50));
  const off = Math.max(0, Number(offset) || 0);
  const [rows, [{ n }]] = await Promise.all([
    db.query(`select * from expenses where ${w} order by spent_on desc, created_at desc limit ${lim} offset ${off}`, params),
    db.query(`select count(*)::int as n from expenses where ${w}`, params),
  ]);
  const summary = from && to ? await periodSummary(businessId, from, to, category) : null;
  return { expenses: rows.map(view), total: n, limit: lim, offset: off, summary };
}

// What was spent in [from, to], recurring expenses expanded to each date they
// apply (the same rules as the Overview), in cents, by category.
async function periodSummary(businessId, from, to, category = null) {
  const [all, terms] = await Promise.all([
    db.query('select id, amount_cents, category, spent_on, recurrence, recurs_until from expenses where business_id = $1 and deleted_at is null', [businessId]),
    db.query('select starts_on from school_terms where business_id = $1 order by starts_on', [businessId]),
  ]);
  const rows = category ? all.filter((e) => e.category === category) : all;
  const events = expenseEvents(rows, from, to, terms);
  const byCategory = new Map();
  let recurringCents = 0; let oneOffCents = 0;
  for (const e of events) {
    byCategory.set(e.category, (byCategory.get(e.category) || 0) + e.cents);
    if (e.recurring) recurringCents += e.cents; else oneOffCents += e.cents;
  }
  return {
    from, to, totalCents: recurringCents + oneOffCents, recurringCents, oneOffCents,
    byCategory: [...byCategory.entries()].sort((a, b) => b[1] - a[1]).map(([name, cents]) => ({ name, cents })),
  };
}

async function categories(businessId) {
  const used = await db.query(
    'select category, count(*)::int as n from expenses where business_id = $1 and deleted_at is null group by category order by n desc limit 50',
    [businessId]);
  const names = [...DEFAULT_CATEGORIES];
  for (const u of used) if (!names.some((c) => c.toLowerCase() === u.category.toLowerCase())) names.push(u.category);
  return names;
}

async function createExpense({ businessId, input, actor, req }) {
  const v = validateExpense(input, { today: nairobiYmd() });
  if (v.errors) throw new ExpenseError('Check the highlighted fields', 400, v.errors);
  const row = await db.insert('expenses', { businessId, ...v.value, createdBy: actor?.uid || null });
  await audit(businessId, 'expense.created', { actor, req, target: { expenseId: row.id }, meta: { amountCents: v.value.amountCents, category: v.value.category, recurrence: v.value.recurrence } });
  return view(row);
}

async function updateExpense({ businessId, id, input, actor, req }) {
  const v = validateExpense(input, { today: nairobiYmd() });
  if (v.errors) throw new ExpenseError('Check the highlighted fields', 400, v.errors);
  const row = await db.one(
    `update expenses set amount_cents = $3, category = $4, spent_on = $5, recurrence = $6, recurs_until = $7, note = $8, updated_at = now()
      where id = $1 and business_id = $2 and deleted_at is null returning *`,
    [id, businessId, v.value.amountCents, v.value.category, v.value.spentOn, v.value.recurrence, v.value.recursUntil, v.value.note]);
  if (!row) throw new ExpenseError('Expense not found', 404);
  await audit(businessId, 'expense.updated', { actor, req, target: { expenseId: id }, meta: { amountCents: v.value.amountCents, category: v.value.category } });
  return view(row);
}

async function deleteExpense({ businessId, id, actor, req }) {
  const row = await db.one(
    'update expenses set deleted_at = now(), updated_at = now() where id = $1 and business_id = $2 and deleted_at is null returning id, amount_cents, category',
    [id, businessId]);
  if (!row) throw new ExpenseError('Expense not found', 404);
  await audit(businessId, 'expense.deleted', { actor, req, target: { expenseId: id }, meta: { amountCents: Number(row.amountCents), category: row.category } });
}

// ── CSV import ───────────────────────────────────────────────────────────────
// Columns (header row, any order, case-insensitive):
//   date*, amount*, category*, recurrence, until, note

const ALIASES = {
  date: ['date', 'spent_on', 'spent on', 'day'],
  amount: ['amount', 'amount (kes)', 'kes', 'cost', 'value'],
  category: ['category', 'type', 'expense type'],
  recurrence: ['recurrence', 'repeat', 'repeats', 'frequency', 'recurring'],
  until: ['until', 'end', 'end date', 'end_date', 'recurs_until'],
  note: ['note', 'notes', 'description', 'details', 'memo'],
};
const TEMPLATE_CSV = 'date,amount,category,recurrence,until,note\n2026-12-01,85000,Salaries,monthly,,Teaching staff\n2026-12-05,12500,Utilities,one-off,,Electricity\n';

function previewExpenseImport(csv, { today = nairobiYmd() } = {}) {
  if (typeof csv !== 'string' || !csv.trim()) throw new ExpenseError('The file is empty');
  if (Buffer.byteLength(csv) > MAX_BYTES) throw new ExpenseError(`The file is too large. The limit is ${MAX_BYTES / 1024} KB`);
  const rows = parseCsv(csv);
  if (rows.length < 2) throw new ExpenseError('Add a header row and at least one expense');
  if (rows.length - 1 > MAX_ROWS) throw new ExpenseError(`No more than ${MAX_ROWS} expenses per file`);
  const idx = {};
  rows[0].forEach((h, i) => {
    const key = String(h).trim().toLowerCase();
    for (const [f, names] of Object.entries(ALIASES)) if (names.includes(key) && idx[f] === undefined) idx[f] = i;
  });
  const missing = ['date', 'amount', 'category'].filter((f) => idx[f] === undefined);
  if (missing.length) throw new ExpenseError(`Missing column${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}`);
  const cell = (r, f) => (idx[f] === undefined ? '' : String(r[idx[f]] ?? '').trim());

  const out = rows.slice(1).map((r, i) => {
    const v = validateExpense({
      date: cell(r, 'date'), amount: cell(r, 'amount'), category: cell(r, 'category'),
      recurrence: cell(r, 'recurrence') || 'none', until: cell(r, 'until'), note: cell(r, 'note'),
    }, { today });
    return { row: i + 2, ...(v.errors ? { errors: Object.values(v.errors) } : { expense: v.value }) };
  });
  const valid = out.filter((r) => r.expense);
  return {
    rows: out, valid: valid.length, invalid: out.length - valid.length,
    totalCents: valid.reduce((s, r) => s + r.expense.amountCents, 0),
    fingerprint: crypto.createHash('sha256').update(csv).digest('hex').slice(0, 32),
  };
}

// Saves the valid rows. `importId` (from the client, per upload) makes a
// re-send safe: rows already saved for it are skipped, never duplicated.
async function commitExpenseImport({ businessId, importId, csv, actor, req }) {
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(String(importId || ''))) throw new ExpenseError('Missing import id');
  const p = previewExpenseImport(csv);
  if (!p.valid) throw new ExpenseError('No valid rows to import. Fix the errors and upload again');
  let created = 0;
  await db.tx(async (c) => {
    for (const r of p.rows) {
      if (!r.expense) continue;
      const res = await c.query(
        `insert into expenses (business_id, amount_cents, category, spent_on, recurrence, recurs_until, note, import_id, import_row, created_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         on conflict (business_id, import_id, import_row) where import_id is not null do nothing returning id`,
        [businessId, r.expense.amountCents, r.expense.category, r.expense.spentOn, r.expense.recurrence,
          r.expense.recursUntil, r.expense.note, importId, r.row, actor?.uid || null]);
      created += res.length;
    }
  });
  await audit(businessId, 'expense.imported', { actor, req, target: { importId }, meta: { created, valid: p.valid, invalid: p.invalid, totalCents: p.totalCents } });
  return { created, skipped: p.valid - created, invalid: p.invalid, totalCents: p.totalCents };
}

// ── School terms ─────────────────────────────────────────────────────────────

const termView = (t) => ({ id: t.id, name: t.name, startsOn: ymd(t.startsOn), endsOn: ymd(t.endsOn) });

async function listTerms(businessId) {
  return (await db.query('select * from school_terms where business_id = $1 order by starts_on', [businessId])).map(termView);
}

// Replaces the business's whole term list (the form edits it as one list).
async function saveTerms({ businessId, list, actor, req }) {
  const v = validateTerms(list);
  if (v.error) throw new ExpenseError(v.error);
  const saved = await db.tx(async (c) => {
    await c.query('delete from school_terms where business_id = $1', [businessId]);
    const rows = [];
    for (const t of v.terms) rows.push(await c.insert('school_terms', { businessId, ...t }));
    return rows;
  });
  await audit(businessId, 'school_terms.updated', { actor, req, meta: { count: saved.length } });
  return saved.map(termView);
}

module.exports = {
  listExpenses, categories, createExpense, updateExpense, deleteExpense,
  previewExpenseImport, commitExpenseImport, listTerms, saveTerms, ExpenseError, TEMPLATE_CSV, ymd,
};
