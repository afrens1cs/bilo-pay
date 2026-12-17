// Expenses, school terms and the analytics endpoint against a real database.
const h = require('./setup');
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const supabaseAuth = require('../../src/config/supabaseAuth');
supabaseAuth.authenticate = async (token) => {
  if (token === 'biz1' || token === 'biz2') return { uid: token, email: `${token}@example.test`, authUserId: `auth-${token}` };
  throw new supabaseAuth.AuthError('bad token', 401);
};

const { db, BIZ, reset, makeStk, makeInvoice } = h;
const OTHER = 'biz2';

const app = express();
app.use(express.json({ limit: '600kb' }));
app.use('/api/expenses', require('../../src/routes/expenses'));
app.use('/api/dashboard', require('../../src/routes/dashboard'));
let server; let base;

async function call(method, path, { token = BIZ, body } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

before(async () => {
  await reset();
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
beforeEach(async () => {
  await reset();
  await db.insert('businesses', { id: OTHER, name: 'Other School', isActive: true, shortcode: '600000', accountType: 'paybill' }, { returning: null });
});
after(async () => { server.close(); await new Promise((r) => setTimeout(r, 100)); await db.pool.end(); });

const expense = { amount: '12,500.50', category: 'Utilities', spentOn: '2026-12-05', recurrence: 'none', note: 'Electricity' };

test('sign-in required for every expense and analytics route', async () => {
  for (const [m, p] of [['GET', '/api/expenses'], ['POST', '/api/expenses'], ['GET', '/api/expenses/terms'], ['GET', '/api/dashboard/analytics']]) {
    assert.equal((await call(m, p, { token: null })).status, 401, `${m} ${p}`);
  }
});

test('create, list, edit and soft-delete an expense; amounts are stored in cents; audited', async () => {
  const c = await call('POST', '/api/expenses', { body: expense });
  assert.equal(c.status, 201, JSON.stringify(c.json));
  assert.equal(c.json.expense.amountCents, 1250050);
  assert.equal(c.json.expense.spentOn, '2026-12-05');
  const id = c.json.expense.id;

  const list = await call('GET', '/api/expenses');
  assert.equal(list.json.total, 1);

  const u = await call('PUT', `/api/expenses/${id}`, { body: { ...expense, amount: 100, recurrence: 'monthly', recursUntil: '2027-06-05' } });
  assert.equal(u.status, 200);
  assert.equal(u.json.expense.amountCents, 10000);
  assert.equal(u.json.expense.recurrence, 'monthly');

  assert.equal((await call('DELETE', `/api/expenses/${id}`)).status, 200);
  assert.equal((await call('GET', '/api/expenses')).json.total, 0);
  const row = await db.one('select deleted_at from expenses where id = $1', [id]);
  assert.ok(row.deletedAt, 'kept as history, not removed');
  assert.equal((await call('DELETE', `/api/expenses/${id}`)).status, 404);

  const events = (await db.query("select event from audit_log where business_id = $1 and event like 'expense.%' order by id", [BIZ])).map((r) => r.event);
  assert.deepEqual(events, ['expense.created', 'expense.updated', 'expense.deleted']);
});

test('month list: recurring expenses that started earlier are included; summary totals each occurrence in cents', async () => {
  await call('POST', '/api/expenses', { body: { amount: 1000, category: 'Rent', spentOn: '2026-10-01', recurrence: 'monthly' } });
  await call('POST', '/api/expenses', { body: { amount: 50, category: 'Transport', spentOn: '2026-12-01', recurrence: 'weekly', recursUntil: '2026-12-15' } });
  await call('POST', '/api/expenses', { body: { amount: '12.30', category: 'Utilities', spentOn: '2026-12-31', recurrence: 'none' } });
  await call('POST', '/api/expenses', { body: { amount: 999, category: 'Utilities', spentOn: '2026-11-30', recurrence: 'none' } });

  const r = await call('GET', '/api/expenses?from=2026-12-01&to=2026-12-31');
  assert.equal(r.status, 200);
  assert.equal(r.json.total, 3, 'Rent (from October), Transport, 31 Dec Utilities — not the November one');
  const s = r.json.summary;
  // Rent 1 Dec; Transport 1, 8, 15 Dec; Utilities 31 Dec.
  assert.equal(s.recurringCents, 100000 + 3 * 5000);
  assert.equal(s.oneOffCents, 1230);
  assert.equal(s.totalCents, 116230);
  assert.deepEqual(s.byCategory, [{ name: 'Rent', cents: 100000 }, { name: 'Transport', cents: 15000 }, { name: 'Utilities', cents: 1230 }]);

  const c = await call('GET', '/api/expenses?from=2026-12-01&to=2026-12-31&category=Transport');
  assert.equal(c.json.total, 1);
  assert.equal(c.json.summary.totalCents, 15000);
  assert.equal((await call('GET', '/api/expenses?from=2026-12-01&to=2026-12-31', { token: OTHER })).json.summary.totalCents, 0);
});

test('validation errors come back per field', async () => {
  const r = await call('POST', '/api/expenses', { body: { amount: '-3', category: '', spentOn: 'tomorrow', recurrence: 'daily' } });
  assert.equal(r.status, 400);
  assert.deepEqual(Object.keys(r.json.fieldErrors).sort(), ['amount', 'category', 'recurrence', 'spentOn']);
});

test('another merchant can’t see, edit or delete my expenses or terms', async () => {
  const c = await call('POST', '/api/expenses', { body: expense });
  const id = c.json.expense.id;
  assert.equal((await call('GET', '/api/expenses', { token: OTHER })).json.total, 0);
  assert.equal((await call('PUT', `/api/expenses/${id}`, { token: OTHER, body: expense })).status, 404);
  assert.equal((await call('DELETE', `/api/expenses/${id}`, { token: OTHER })).status, 404);
  assert.equal((await db.one('select amount_cents from expenses where id = $1', [id])).amountCents, 1250050);

  await call('PUT', '/api/expenses/terms', { body: { terms: [{ name: 'Term 1', startsOn: '2027-01-05', endsOn: '2027-04-01' }] } });
  assert.equal((await call('GET', '/api/expenses/terms', { token: OTHER })).json.terms.length, 0);
  // My analytics include my expense; theirs don't.
  const mine = await call('GET', '/api/dashboard/analytics?range=1y');
  const theirs = await call('GET', '/api/dashboard/analytics?range=1y', { token: OTHER });
  assert.equal(theirs.json.cards.expenses.available, false);
  assert.equal(mine.json.cards.expenses.available, true);
});

test('CSV import: preview reports row errors; commit saves valid rows once, even if re-sent', async () => {
  const csv = 'Date,Amount,Category,Recurrence,Until,Note\n'
    + '01/12/2026,"85,000",Salaries,monthly,,Teaching staff\n'
    + '2026-12-05,12500,Utilities,one-off,,Electricity\n'
    + '2026-13-01,abc,,daily,,broken\n';
  const p = await call('POST', '/api/expenses/import/preview', { body: { csv } });
  assert.equal(p.status, 200);
  assert.equal(p.json.valid, 2);
  assert.equal(p.json.invalid, 1);
  assert.equal(p.json.totalCents, 9750000);
  assert.equal(p.json.rows[2].row, 4);
  assert.ok(p.json.rows[2].errors.length >= 3);

  const c1 = await call('POST', '/api/expenses/import/commit', { body: { csv, importId: 'imp_12345678' } });
  assert.equal(c1.json.created, 2);
  const c2 = await call('POST', '/api/expenses/import/commit', { body: { csv, importId: 'imp_12345678' } });
  assert.equal(c2.json.created, 0);
  assert.equal(c2.json.skipped, 2);
  assert.equal((await call('GET', '/api/expenses')).json.total, 2);

  assert.equal((await call('POST', '/api/expenses/import/preview', { body: { csv: 'amount,category\n5,x\n' } })).status, 400);
});

test('terms: saved as a whole list, sorted; overlaps refused', async () => {
  const ok = await call('PUT', '/api/expenses/terms', { body: { terms: [
    { name: 'Term 2', startsOn: '2027-04-28', endsOn: '2027-08-01' },
    { name: 'Term 1', startsOn: '2027-01-05', endsOn: '2027-04-01' },
  ] } });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json.terms.map((t) => [t.name, t.startsOn]), [['Term 1', '2027-01-05'], ['Term 2', '2027-04-28']]);
  const bad = await call('PUT', '/api/expenses/terms', { body: { terms: [
    { name: 'A', startsOn: '2027-01-05', endsOn: '2027-04-01' }, { name: 'B', startsOn: '2027-03-01', endsOn: '2027-05-01' },
  ] } });
  assert.equal(bad.status, 400);
  assert.equal((await call('GET', '/api/expenses/terms')).json.terms.length, 2);
});

test('analytics endpoint: full history (not just 20 rows), success only, retries and archives handled', async () => {
  const now = Date.now();
  const ago = (d) => new Date(now - d * 86400000);
  // 25 successful payments (more than the old 20-row view), KES 100 each.
  for (let i = 0; i < 25; i++) {
    await makeStk(`ws_ok_${i}`, { status: 'success', amount: 100, receiptNumber: `RCP${i}`, createdAt: ago(i % 6), completedAt: ago(i % 6) });
  }
  // A failed attempt retried successfully: one payment, one success.
  await makeStk('ws_f1', { status: 'failed', amount: 50, createdAt: ago(1) });
  await makeStk('ws_f1_r', { status: 'success', amount: 50, receiptNumber: 'RCPR', retryOf: 'ws_f1', rootCheckoutId: 'ws_f1', createdAt: ago(1) });
  // An archived failure and an active one.
  await makeStk('ws_arch', { status: 'timed_out', amount: 70, createdAt: ago(2), archivedAt: ago(1) });
  await makeStk('ws_bad', { status: 'failed', amount: 70, createdAt: ago(2), failureLabel: 'Cancelled by customer' });
  await makeInvoice({ amountDue: 1000, dueDate: new Date(now - 40 * 86400000).toISOString().slice(0, 10) });
  await call('POST', '/api/expenses', { body: { ...expense, amount: 500, spentOn: new Date(now + 3 * 3600000).toISOString().slice(0, 10) } });

  const r = await call('GET', '/api/dashboard/analytics?range=7d');
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const d = r.json;
  assert.equal(d.timeZone, 'Africa/Nairobi');
  assert.equal(d.cards.collected.cents, 25 * 10000 + 5000);
  assert.equal(d.cards.collected.count, 26);
  assert.equal(d.outcomes.success, 26);
  assert.equal(d.outcomes.failed, 1);
  assert.equal(d.cards.failed.archived, 1);
  assert.equal(d.cards.expenses.cents, 50000);
  assert.equal(d.cards.surplus.cents, 25 * 10000 + 5000 - 50000);
  assert.equal(d.cards.outstanding.overdueCount, 1);
  assert.equal(d.cards.outstanding.overdueCents, 100000);
  assert.match(d.cards.collected.range.label, /\d+ \w{3}.*– \d+ \w{3} \d{4}/);
  assert.equal(d.series.length, 7);
  // 6 days of history: projections are withheld, with the reason.
  assert.equal(d.projections.month.income.available, false);
  assert.ok(d.projections.month.income.reason);
  assert.equal((await call('GET', '/api/dashboard/analytics?range=2y')).status, 400);
});
