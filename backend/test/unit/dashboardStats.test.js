const test = require('node:test');
const assert = require('node:assert/strict');
const { buildDashboardStats } = require('../../src/services/dashboardStats');

// Noon in Nairobi (UTC+3) on 2026-11-28.
const NOW = new Date('2026-11-28T09:00:00Z');
const daysAgo = (n, hourUtc = 9) => new Date(Date.UTC(2026, 10, 28 - n, hourUtc));

const txns = [
  { status: 'success', amount: 1000, phone: '********5678', createdAt: daysAgo(0) },
  { status: 'success', amount: 2500, phone: '********1111', createdAt: daysAgo(3) },
  { status: 'success', amount: 4000, phone: '********2222', createdAt: daysAgo(45) },
  { status: 'success', amount: 700,  phone: '********3333', createdAt: null },       // no date
  { status: 'pending', amount: 9000, phone: '********4444', createdAt: daysAgo(1) },
  { status: 'failed',  amount: 8000, phone: '********5555', createdAt: daysAgo(0, 6) },
  { status: 'failed',  amount: 300,  phone: '********6666', createdAt: daysAgo(2) },
  { status: 'pending', amount: 50,   phone: '********7777', createdAt: daysAgo(5) },
  { status: 'weird',   amount: 10,   phone: '********8888', createdAt: daysAgo(6) },  // unknown → pending
];

test('totals match the hero card: success only, all rows', () => {
  const s = buildDashboardStats(txns, { now: NOW });
  assert.deepEqual(s.totals, { count: 9, successCount: 4, collected: 8200 });
});

test('pending and failed never count as collected', () => {
  const s = buildDashboardStats(txns, { now: NOW });
  const all90 = s.collections[90].reduce((a, d) => a + d.amount, 0);
  assert.equal(all90, 1000 + 2500 + 4000);           // undated success can't be placed on a day
  assert.equal(s.collectionsTotal[7], 3500);
  assert.equal(s.collectionsTotal[30], 3500);
  assert.equal(s.collectionsTotal[90], 7500);
  assert.equal(s.undated, 1);
});

test('collections cover exactly n calendar days, oldest first, ending today (Nairobi)', () => {
  const s = buildDashboardStats(txns, { now: NOW });
  for (const n of [7, 30, 90]) assert.equal(s.collections[n].length, n);
  assert.equal(s.collections[7].at(-1).date, '2026-11-28');
  assert.equal(s.collections[7][0].date, '2026-11-22');
  assert.equal(s.collections[7].at(-1).amount, 1000);
});

test('outcomes count every row; unknown status is pending', () => {
  const s = buildDashboardStats(txns, { now: NOW });
  assert.deepEqual(s.outcomes, { success: 4, pending: 3, failed: 2 });
});

test('perDay splits the last 7 days by outcome', () => {
  const s = buildDashboardStats(txns, { now: NOW });
  assert.equal(s.perDay.length, 7);
  assert.deepEqual(s.perDay.at(-1), { day: '2026-11-28', success: 1, pending: 0, failed: 1 });
});

test('attention: latest 4 failed/pending, newest first, last-4 phone only', () => {
  const s = buildDashboardStats(txns, { now: NOW });
  assert.equal(s.attention.length, 4);
  assert.deepEqual(s.attention.map((a) => a.phoneLast4), ['5555', '4444', '6666', '7777']);
  assert.ok(s.attention.every((a) => a.status !== 'success'));
  assert.ok(!JSON.stringify(s.attention).includes('*'));
});

test('empty input gives zeroed, well-formed output', () => {
  const s = buildDashboardStats([], { now: NOW });
  assert.deepEqual(s.totals, { count: 0, successCount: 0, collected: 0 });
  assert.equal(s.collections[30].length, 30);
  assert.deepEqual(s.attention, []);
});

test('Firestore Timestamp-like createdAt is supported', () => {
  const ts = { toDate: () => daysAgo(0) };
  const s = buildDashboardStats([{ status: 'success', amount: 5, createdAt: ts }], { now: NOW });
  assert.equal(s.collectionsTotal[7], 5);
});
