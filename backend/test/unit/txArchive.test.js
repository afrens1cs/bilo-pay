// Archiving failed attempts: pure rules, dashboard counts, reports.
// Pure-logic tests: config/db creates a lazy pool that never connects here.
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://unit-test@127.0.0.1:1/none';
const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  isArchived, isArchivable, handlingFor, cleanArchiveReason, ACTIVE_SQL, ARCHIVED_SQL, MAX_ARCHIVE_REASON,
} = require('../../src/lib/txArchive');
const { buildDashboardStats } = require('../../src/services/dashboardStats');
const { summarizeTransactions } = require('../../src/lib/txClassify');
const { buildReport } = require('../../src/services/reports');
const { toCsv } = require('../../src/services/reportExports');
const { parseListQuery, toArchivedView, ArchiveError } = require('../../src/services/paymentArchive');

const now = new Date('2026-12-17T09:00:00Z');
const at = (iso) => new Date(iso);
const ARCHIVED_AT = at('2026-12-17T08:00:00Z');

test('only failed or timed-out attempts are archivable; a late success is never "archived"', () => {
  assert.equal(isArchivable({ status: 'failed' }), true);
  assert.equal(isArchivable({ status: 'timed_out' }), true);
  for (const status of ['success', 'pending', 'duplicate', undefined]) assert.equal(isArchivable({ status }), false);

  assert.equal(isArchived({ status: 'failed', archivedAt: ARCHIVED_AT }), true);
  assert.equal(isArchived({ status: 'failed', archivedAt: null }), false);
  // Archived, then M-Pesa confirmed it: it is a success, not an archived failure.
  assert.equal(isArchived({ status: 'success', archivedAt: ARCHIVED_AT }), false);
  assert.match(ACTIVE_SQL, /^not \(archived_at is not null and status in \('failed', 'timed_out'\)\)$/);
  assert.match(ARCHIVED_SQL, /archived_at is not null/);
});

test('failure classification: retry, verify first, settings flag, never-retry', () => {
  assert.deepEqual(
    ['cancelled', 'not_sent', 'no_response', 'insufficient_funds', 'till_mismatch', 'limit', 'unknown']
      .map((failureReason) => handlingFor({ status: 'failed', failureReason }).retry),
    ['yes', 'yes', 'yes', 'yes', 'yes', 'no', 'yes']);
  assert.equal(handlingFor({ status: 'timed_out', failureReason: 'timed_out' }).retry, 'verify');
  assert.equal(handlingFor({ status: 'timed_out', failureReason: 'cancelled' }).reasonKey, 'timed_out');
  assert.equal(handlingFor({ status: 'failed', failureReason: 'till_mismatch' }).flag, 'mpesa_settings');
  assert.equal(handlingFor({ status: 'failed', failureReason: 'not_sent' }).suggestNewNumber, true);
  assert.equal(handlingFor({ status: 'failed', failureReason: 'something new' }).reasonKey, 'unknown');
  assert.equal(handlingFor({ status: 'failed' }).archivable, true);
  assert.equal(handlingFor({ status: 'success' }).archivable, false);
});

test('archive reason is optional, trimmed, and bounded', () => {
  assert.equal(cleanArchiveReason(undefined), null);
  assert.equal(cleanArchiveReason('   '), null);
  assert.equal(cleanArchiveReason('  Paid  in\ncash '), 'Paid in cash');
  assert.throws(() => cleanArchiveReason(42), TypeError);
  assert.throws(() => cleanArchiveReason('x'.repeat(MAX_ARCHIVE_REASON + 1)), RangeError);
});

const ROWS = [
  { id: 's1', status: 'success', amount: 1000, source: 'stk_push', createdAt: at('2026-12-17T07:00:00Z') },
  { id: 'f1', status: 'failed', amount: 500, source: 'stk_push', failureReason: 'cancelled', failureLabel: 'Cancelled by customer', phone: '********1111', phoneEnc: 'x', createdAt: at('2026-12-17T06:00:00Z') },
  { id: 'f2', status: 'failed', amount: 700, source: 'stk_push', failureReason: 'not_sent', phoneEnc: 'x', archivedAt: ARCHIVED_AT, createdAt: at('2026-12-17T05:00:00Z') },
  { id: 't1', status: 'timed_out', amount: 300, source: 'stk_push', phoneEnc: 'x', archivedAt: ARCHIVED_AT, createdAt: at('2026-12-17T04:00:00Z') },
  { id: 'p1', status: 'pending', amount: 200, source: 'stk_push', createdAt: at('2026-12-17T03:00:00Z') },
  // Archived while failed, then a late callback confirmed it.
  { id: 'l1', status: 'success', amount: 900, source: 'stk_push', archivedAt: ARCHIVED_AT, createdAt: at('2026-12-17T02:00:00Z') },
];

test('dashboard: archived failures leave the active counts and Needs attention; late successes still count', () => {
  const s = buildDashboardStats(ROWS, { now, archivedCount: 2 });
  assert.deepEqual(s.outcomes, { success: 2, pending: 1, failed: 1 });
  assert.equal(s.totals.count, 4);
  assert.equal(s.totals.collected, 1900); // s1 + late success l1
  assert.deepEqual(s.archived, { failed: 2 });
  assert.deepEqual(s.attention.map((a) => a.id), ['f1', 'p1']);
  const f1 = s.attention[0];
  assert.equal(f1.archivable, true);
  assert.equal(f1.reasonKey, 'cancelled');
  assert.equal(f1.retryable, true);
  assert.equal(s.attention[1].archivable, false); // pending: never archivable
});

test('dashboard: timed-out rows ask for verification; settings problems are flagged', () => {
  const s = buildDashboardStats([
    { id: 'a', status: 'timed_out', amount: 1, source: 'stk_push', phoneEnc: 'x', createdAt: at('2026-12-17T08:00:00Z') },
    { id: 'b', status: 'failed', failureReason: 'till_mismatch', amount: 1, source: 'stk_push', phoneEnc: 'x', createdAt: at('2026-12-17T07:00:00Z') },
    { id: 'c', status: 'failed', failureReason: 'limit', amount: 1, source: 'stk_push', phoneEnc: 'x', createdAt: at('2026-12-17T06:00:00Z') },
  ], { now });
  const by = Object.fromEntries(s.attention.map((a) => [a.id, a]));
  assert.equal(by.a.verifyBeforeRetry, true);
  assert.equal(by.b.flag, 'mpesa_settings');
  assert.equal(by.c.retryable, false); // over the M-Pesa limit: resending can't help
  assert.deepEqual(s.archived, { failed: 0 });
});

test('reports keep archived failures in the history and say which are archived', () => {
  const sum = summarizeTransactions(ROWS);
  assert.deepEqual(sum.failed, { count: 3, amount: 1500, archived: { count: 2, amount: 1000 } });
  assert.equal(sum.collected.amount, 1900);

  const report = buildReport({ range: { from: '2026-12-01', to: '2026-12-17', days: 17 }, txns: ROWS, refunds: [], invoices: [] });
  const byId = Object.fromEntries(report.payments.map((p) => [p.id, p]));
  assert.equal(byId.f2.statusLabel, 'Failed (archived)');
  assert.equal(byId.t1.statusLabel, 'Timed out (archived)');
  assert.equal(byId.f1.statusLabel, 'Failed');
  assert.equal(byId.l1.statusLabel, 'Paid');
  assert.equal(byId.l1.archived, false);
  assert.match(toCsv(report), /Of which archived,2,1000/);
});

test('archived list query: defaults, bounds and rejects bad input', () => {
  assert.deepEqual(parseListQuery({}), { q: null, reason: null, limit: 25, offset: 0 });
  assert.deepEqual(parseListQuery({ q: ' SKL1 ', reason: 'cancelled', limit: '10', offset: '20' }), { q: 'SKL1', reason: 'cancelled', limit: 10, offset: 20 });
  assert.equal(parseListQuery({ reason: 'all' }).reason, null);
  for (const bad of [{ q: 'x'.repeat(61) }, { reason: "x'; drop" }, { limit: '0' }, { limit: '101' }, { offset: '-1' }, { q: ['a'] }]) {
    assert.throws(() => parseListQuery(bad), ArchiveError);
  }
});

test('archived view keeps the history but never the encrypted phone', () => {
  const v = toArchivedView({
    id: 'ws_CO_1', status: 'failed', amount: '700.00', phone: '********5678', phoneEnc: 'secret',
    receiptNumber: null, resultCode: 1032, resultDesc: 'Request cancelled by user', failureReason: 'cancelled',
    failureLabel: 'Cancelled by customer', archivedAt: ARCHIVED_AT, archivedBy: 'owner@example.test', archiveReason: 'Paid in cash',
  });
  assert.equal(v.amount, 700);
  assert.equal(v.phone, '•••• 5678');
  assert.equal(v.resultCode, 1032);
  assert.equal(v.archiveReason, 'Paid in cash');
  assert.ok(!JSON.stringify(v).includes('secret'));
  assert.ok(!('phoneEnc' in v));
});
