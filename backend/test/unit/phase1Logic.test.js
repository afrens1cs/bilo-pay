// Pure logic behind the Phase 1 reliability work. Modules that touch Firestore
// are loaded against an (unused) emulator host so nothing reaches a real project.
process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:1';
// Pure-logic tests: config/db creates a lazy pool that never connects here.
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://unit-test@127.0.0.1:1/none';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { nextAction, dueAt, SCHEDULE_MIN, MAX_ATTEMPTS } = require('../../src/services/stkReconciler');
const { slide, friendlyMessage } = require('../../src/services/stkRateLimit');
const { retryAmount } = require('../../src/services/paymentRetry');
const { validateMpesaInput, CredentialsError } = require('../../src/services/businessCredentials');
const { scrub } = require('../../src/services/audit');
const { buildDashboardStats } = require('../../src/services/dashboardStats');

const MIN = 60 * 1000;
const T0 = Date.UTC(2026, 10, 28, 9, 0, 0);
const stk = (f = {}) => ({ status: 'pending', source: 'stk_push', createdAt: new Date(T0), queryAttempts: 0, ...f });

// ── Stuck-payment reconciler schedule ──────────────────────────────────────
test('reconciler: waits 2 minutes, then follows the schedule', () => {
  assert.equal(nextAction(stk(), T0 + 1 * MIN), 'wait');
  assert.equal(nextAction(stk(), T0 + 2 * MIN), 'query');
  assert.equal(nextAction(stk({ queryAttempts: 1 }), T0 + 2.5 * MIN), 'wait');
  assert.equal(nextAction(stk({ queryAttempts: 1 }), T0 + 3 * MIN), 'query');
  assert.equal(dueAt(T0, MAX_ATTEMPTS - 1), T0 + SCHEDULE_MIN.at(-1) * MIN);
});

test('reconciler: times out only after the last check had 5 minutes', () => {
  const done = stk({ queryAttempts: MAX_ATTEMPTS });
  assert.equal(nextAction(done, T0 + 31 * MIN), 'wait');
  assert.equal(nextAction(done, T0 + 35 * MIN), 'time_out');
});

test('reconciler: respects leases and ignores non-STK / resolved rows', () => {
  assert.equal(nextAction(stk({ leaseUntil: T0 + 10 * MIN }), T0 + 5 * MIN), 'wait');
  assert.equal(nextAction(stk({ source: 'c2b' }), T0 + 5 * MIN), 'skip');
  assert.equal(nextAction(stk({ status: 'success' }), T0 + 5 * MIN), 'skip');
  assert.equal(nextAction(stk({ status: 'timed_out' }), T0 + 50 * MIN), 'skip');
});

// ── Rate limit window ──────────────────────────────────────────────────────
test('rate limit: 3 per 10 minutes, sliding', () => {
  const lim = { max: 3, windowMs: 10 * MIN };
  let hits = [];
  for (let i = 0; i < 3; i += 1) {
    const r = slide(hits, T0 + i * MIN, lim);
    assert.equal(r.allowed, true);
    hits = r.hits;
  }
  const blocked = slide(hits, T0 + 3 * MIN, lim);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterMs, 7 * MIN); // first hit leaves the window at T0+10
  assert.equal(slide(hits, T0 + 10 * MIN + 1, lim).allowed, true);
  assert.match(friendlyMessage('phone', 7 * MIN), /wait 7 minutes/);
  assert.match(friendlyMessage('ip', 30 * 1000), /wait 1 minute /);
});

// ── Retry amount ───────────────────────────────────────────────────────────
test('retry asks for the same amount, capped at what is still owed', () => {
  assert.equal(retryAmount({ amount: 5000 }, null, null), 5000);
  const inv = { amountDue: 10000, amountPaid: 7000, status: 'partial', partialPaymentAllowed: true };
  assert.equal(retryAmount({ amount: 5000 }, inv, {}), 3000);
  assert.equal(retryAmount({ amount: 2000 }, inv, {}), 2000);
  assert.equal(retryAmount({ amount: 5000 }, { amountDue: 100, amountPaid: 100, status: 'paid' }, {}), 0);
  assert.equal(retryAmount({ amount: 5000 }, { amountDue: 5000, amountPaid: 0, status: 'cancelled' }, {}), 0);
});

// ── Credentials input ──────────────────────────────────────────────────────
test('M-Pesa credentials are validated', () => {
  assert.deepEqual(validateMpesaInput({ shortcode: ' 174379 ', passkey: 'x'.repeat(64), accountType: 'paybill', accountNumber: 'DCK' }),
    { shortcode: '174379', passkey: 'x'.repeat(64), accountType: 'paybill', accountNumber: 'DCK', storeNumber: null });
  assert.equal(validateMpesaInput({ shortcode: '5512238', accountType: 'till' }).passkey, null); // keep stored passkey
  assert.throws(() => validateMpesaInput({ shortcode: '12', accountType: 'paybill', accountNumber: 'A' }), CredentialsError);
  assert.throws(() => validateMpesaInput({ shortcode: '174379', accountType: 'bank' }), CredentialsError);
  assert.equal(validateMpesaInput({ shortcode: '174379', accountType: 'paybill', accountNumber: '  ' }).accountNumber, null); // blank = student's name
  assert.throws(() => validateMpesaInput({ shortcode: '174379', accountType: 'till', passkey: 'short' }), CredentialsError);
});

// ── Audit log never stores secrets or full phones ──────────────────────────
test('audit scrub drops secrets and phones, keeps masked values', () => {
  const out = scrub({ passkey: 'pk', token: 't', phone: '254712345678', phoneMasked: '•••• 5678', nested: { apiKey: 'k', ok: 1 }, amount: 5 });
  assert.deepEqual(out, { phoneMasked: '•••• 5678', nested: { ok: 1 }, amount: 5 });
});

// ── Dashboard totals with the new statuses ─────────────────────────────────
test('stats: timed_out counts as failed, duplicates never count, reasons + retry flags', () => {
  const now = new Date(T0);
  const s = buildDashboardStats([
    { id: 'a', status: 'success', amount: 1000, createdAt: new Date(T0 - MIN) },
    { id: 'c2b', status: 'duplicate', amount: 1000, createdAt: new Date(T0 - MIN) },
    { id: 'b', status: 'failed', source: 'stk_push', phoneEnc: 'x', failureLabel: 'Cancelled by customer', amount: 500, createdAt: new Date(T0 - 2 * MIN) },
    { id: 'c', status: 'timed_out', source: 'stk_push', amount: 700, createdAt: new Date(T0 - 3 * MIN) },
    { id: 'd', status: 'pending', source: 'stk_push', amount: 900, createdAt: new Date(T0 - 4 * MIN) },
    { id: 'e', status: 'failed', source: 'stk_push', phoneEnc: 'x', latestRetryId: 'f', amount: 500, createdAt: new Date(T0 - 5 * MIN) },
  ], { now });
  assert.deepEqual(s.totals, { count: 5, successCount: 1, collected: 1000 });
  assert.deepEqual(s.outcomes, { success: 1, pending: 1, failed: 3 });
  const byId = Object.fromEntries(s.attention.map((r) => [r.id, r]));
  assert.equal(byId.b.reason, 'Cancelled by customer');
  assert.equal(byId.b.retryable, true);
  assert.equal(byId.c.status, 'timed_out');
  assert.equal(byId.c.retryable, false); // no stored phone (older payment)
  assert.equal(byId.d.reason, 'Checking with M-Pesa');
  assert.equal(byId.e.retryable, false); // already retried
});
