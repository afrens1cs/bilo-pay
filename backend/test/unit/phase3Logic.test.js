// Phase 3 pure logic: report totals (and parity with the hero card), date
// ranges, refund math, Paybill vs Till STK parties, and the export files.
process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:1';
// Pure-logic tests: config/db creates a lazy pool that never connects here.
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://unit-test@127.0.0.1:1/none';
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-bilohub';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { summarizeTransactions } = require('../../src/lib/txClassify');
const { buildDashboardStats } = require('../../src/services/dashboardStats');
const { buildReport, parseRange } = require('../../src/services/reports');
const { validateRefund, refundable } = require('../../src/services/refunds');
const { stkParties, stkQueryShortcode, toAccountReference, studentReference } = require('../../src/lib/mpesaParties');
const { toCsv, toXlsx, toPdf } = require('../../src/services/reportExports');
const { crc32 } = require('../../src/lib/xlsx');

const at = (iso) => new Date(iso);
const TXNS = [
  { id: 'a', status: 'success', amount: 5000, invoiceId: 'inv1', receiptNumber: 'SKA1', phone: '********5678', source: 'stk_push', createdAt: at('2026-11-20T08:00:00Z') },
  { id: 'b', status: 'success', amount: 1200, source: 'c2b', receiptNumber: 'SKB2', createdAt: at('2026-11-21T08:00:00Z') },
  { id: 'c', status: 'duplicate', amount: 5000, source: 'c2b', receiptNumber: 'SKA1', createdAt: at('2026-11-20T08:00:05Z') },
  { id: 'd', status: 'failed', amount: 3000, failureReason: 'cancelled', failureLabel: 'Cancelled by customer', source: 'stk_push', createdAt: at('2026-11-22T08:00:00Z') },
  { id: 'e', status: 'timed_out', amount: 700, source: 'stk_push', createdAt: at('2026-11-22T09:00:00Z') },
  { id: 'f', status: 'pending', amount: 400, source: 'stk_push', createdAt: at('2026-11-23T09:00:00Z') },
  { id: 'g', status: 'weird', amount: 100, createdAt: at('2026-11-23T10:00:00Z') },
];

test('summary: only successes are collected; duplicates never counted; matched vs unmatched', () => {
  const s = summarizeTransactions(TXNS);
  assert.deepEqual(s.collected, { count: 2, amount: 6200 });
  assert.deepEqual(s.matched, { count: 1, amount: 5000 });
  assert.deepEqual(s.unmatched, { count: 1, amount: 1200 });
  assert.deepEqual(s.failed, { count: 2, amount: 3700, archived: { count: 0, amount: 0 } });
  assert.deepEqual(s.pending, { count: 2, amount: 500 }); // unknown status counts as pending
  assert.equal(s.attempts, 6);
  assert.equal(s.matched.amount + s.unmatched.amount, s.collected.amount);
});

test('report totals equal the dashboard hero card for the same payments', () => {
  const hero = TXNS.filter((t) => t.status === 'success').reduce((x, t) => x + t.amount, 0); // hero card rule
  const stats = buildDashboardStats(TXNS, { now: at('2026-11-28T08:00:00Z') });
  const report = buildReport({ range: { from: '2026-11-01', to: '2026-11-28', days: 28 }, txns: TXNS, refunds: [], invoices: [] });
  assert.equal(stats.totals.collected, hero);
  assert.equal(report.summary.collected.amount, hero);
  assert.equal(report.summary.collected.count, stats.totals.successCount);
});

test('refunds: completed reduce net; pending shown separately; cancelled ignored', () => {
  const s = summarizeTransactions(TXNS, [
    { amount: 1000, status: 'completed' }, { amount: 500, status: 'pending' }, { amount: 900, status: 'cancelled' },
  ]);
  assert.deepEqual(s.refunded, { count: 1, amount: 1000, pendingCount: 1, pendingAmount: 500 });
  assert.equal(s.net, 5200);
});

test('report rows: masked phone, plain-language status, invoice number, refundable', () => {
  const r = buildReport({
    range: { from: '2026-11-01', to: '2026-11-28', days: 28 },
    txns: [{ ...TXNS[0], refundedAmount: 2000 }, TXNS[3]], refunds: [], invoices: [{ amountDue: 5000, amountPaid: 5000, status: 'paid' }, { amountDue: 900, amountPaid: 0, status: 'cancelled' }],
    invoiceNo: new Map([['inv1', 'BH-2026-0001']]), biz: { name: 'DCK' },
  });
  const [p, f] = r.payments;
  assert.equal(p.phone, '•••• 5678');
  assert.equal(p.invoiceNumber, 'BH-2026-0001');
  assert.equal(p.date, '2026-11-20');
  assert.equal(p.time, '11:00');
  assert.equal(p.refundable, 3000);
  assert.equal(f.statusLabel, 'Failed');
  assert.equal(f.reason, 'Cancelled by customer');
  assert.equal(f.refundable, 0);
  assert.deepEqual(r.summary.invoiced, { count: 1, amount: 5000, outstanding: 0 });
});

test('date ranges: defaults, order, and one-year cap', () => {
  assert.deepEqual(parseRange({}, '2026-11-28'), { from: '2026-10-30', to: '2026-11-28', days: 30 });
  assert.throws(() => parseRange({ from: '2026-11-28', to: '2026-11-01' }), /before/);
  assert.throws(() => parseRange({ from: '2025-01-01', to: '2026-11-28' }), /one year/);
  assert.throws(() => parseRange({ from: '2026-13-01', to: '2026-11-28' }), /valid/);
  assert.equal(parseRange({ from: '2026-11-28', to: '2026-11-28' }).days, 1);
});

test('refund math: whole KES, never more than what is left, successes only', () => {
  const pay = { status: 'success', amount: 5000, refundedAmount: 1500 };
  assert.equal(refundable(pay), 3500);
  assert.equal(validateRefund(pay, { amount: 3500, reason: 'overpaid' }).amount, 3500);
  assert.equal(validateRefund(pay, { amount: '1,000', reason: 'duplicate' }).status, 'completed');
  assert.equal(validateRefund(pay, { amount: 10, reason: 'duplicate', status: 'pending' }).status, 'pending');
  assert.throws(() => validateRefund(pay, { amount: 3501, reason: 'overpaid' }), /at most KES 3,500/);
  assert.throws(() => validateRefund(pay, { amount: 10.5, reason: 'overpaid' }), /whole amount/);
  assert.throws(() => validateRefund(pay, { amount: 0, reason: 'overpaid' }), /whole amount/);
  assert.throws(() => validateRefund(pay, { amount: 10, reason: 'because' }), /reason/);
  assert.throws(() => validateRefund(pay, { amount: 10, reason: 'other' }), /note/);
  assert.throws(() => validateRefund({ status: 'failed', amount: 5000 }, { amount: 10, reason: 'overpaid' }), /successful/);
  assert.throws(() => validateRefund({ status: 'success', amount: 5000, refundedAmount: 5000 }, { amount: 1, reason: 'overpaid' }), /fully refunded/);
  assert.throws(() => validateRefund(null, { amount: 1, reason: 'overpaid' }), /not found/);
});

test('STK parties: Paybill uses the account number; Till uses store + till', () => {
  assert.deepEqual(stkParties({ accountType: 'paybill', shortcode: '174379', accountNumber: 'DCK' }, { accountRef: 'INV1' }),
    { transactionType: 'CustomerPayBillOnline', businessShortCode: '174379', partyB: '174379', accountReference: 'DCK' });
  assert.deepEqual(stkParties({ accountType: 'till', shortcode: '5512238', storeNumber: '7012345' }, { accountRef: 'BH-2026-0001-X' }),
    { transactionType: 'CustomerBuyGoodsOnline', businessShortCode: '7012345', partyB: '5512238', accountReference: 'BH-2026-0001' });
  assert.equal(stkParties({ accountType: 'till', shortcode: '5512238' }).businessShortCode, '5512238');
  assert.equal(stkQueryShortcode({ accountType: 'till', shortcode: '5512238', storeNumber: '7012345' }), '7012345');
});

test('STK parties: a Paybill without an account number is paid to the student name', () => {
  const paybill = { accountType: 'paybill', shortcode: '4122761', accountNumber: null };
  assert.equal(stkParties(paybill, { accountRef: 'BH20260004', studentName: 'Amani Otieno' }).accountReference, 'Amani Otieno');
  assert.equal(stkParties(paybill, { accountRef: 'BH20260004', studentName: 'Wanjiru-Kamau, Grace' }).accountReference, 'Wanjiru Kama'); // 12 chars max
  assert.equal(stkParties(paybill, { accountRef: 'BH20260004', studentName: '  ' }).accountReference, 'BH20260004'); // no student: invoice ref
  assert.equal(stkParties({ ...paybill, accountNumber: 'DCK' }, { studentName: 'Amani Otieno' }).accountReference, 'DCK'); // fixed account wins
  assert.equal(stkParties({ accountType: 'till', shortcode: '5512238' }, { accountRef: 'INV1', studentName: 'Amani' }).accountReference, 'INV1');
  assert.equal(toAccountReference('  José  N.  Mwangi '), 'Jos N Mwangi');
  assert.equal(studentReference({ students: [{ studentName: '' }, { studentName: 'Baraka Ochieng' }] }), 'Baraka Ochie');
  assert.equal(studentReference({ students: [] }), '');
  assert.equal(studentReference(null), '');
});

// ── Export files ─────────────────────────────────────────────────────────────
const REPORT = buildReport({
  range: { from: '2026-11-01', to: '2026-11-28', days: 28 },
  txns: [...TXNS, { id: 'h', status: 'success', amount: 50, receiptNumber: '=HYPERLINK("x")', createdAt: at('2026-11-24T09:00:00Z') }],
  refunds: [{ id: 'r1', amount: 1000, status: 'completed', reason: 'overpaid', createdAt: at('2026-11-25T09:00:00Z') }],
  invoices: [], biz: { name: 'Dance Centre <Kenya> & Co', accountType: 'paybill', shortcode: '174379' },
});

test('CSV export: totals, formula-safe cells, Excel-friendly BOM', () => {
  const csv = toCsv(REPORT);
  assert.ok(csv.startsWith('﻿'));
  assert.match(csv, /Collected \(successful payments\),3,6250/);
  assert.match(csv, /Net collected,,5250/);
  assert.ok(csv.includes(`"'=HYPERLINK(""x"")"`)); // never a live formula
  assert.ok(!csv.includes('254712345678'));
});

// Reads a stored (uncompressed) zip back into { name: text }.
function unzipStored(buf) {
  const out = {};
  let i = 0;
  while (buf.readUInt32LE(i) === 0x04034b50) {
    const size = buf.readUInt32LE(i + 18), nameLen = buf.readUInt16LE(i + 26), extra = buf.readUInt16LE(i + 28);
    const crc = buf.readUInt32LE(i + 14);
    const name = buf.slice(i + 30, i + 30 + nameLen).toString();
    const data = buf.slice(i + 30 + nameLen + extra, i + 30 + nameLen + extra + size);
    assert.equal(crc32(data), crc, `crc of ${name}`);
    out[name] = data.toString();
    i += 30 + nameLen + extra + size;
  }
  return out;
}

test('Excel export: valid workbook with Summary, Payments and Refunds sheets', () => {
  const files = unzipStored(toXlsx(REPORT));
  assert.ok(files['[Content_Types].xml'] && files['xl/workbook.xml'] && files['xl/styles.xml']);
  assert.match(files['xl/workbook.xml'], /name="Summary".*name="Payments".*name="Refunds"/);
  assert.match(files['xl/worksheets/sheet1.xml'], /Dance Centre &lt;Kenya&gt; &amp; Co/);
  assert.match(files['xl/worksheets/sheet1.xml'], /<v>6250<\/v>/);
  assert.ok(!/<f>/.test(files['xl/worksheets/sheet2.xml'])); // no formulas, ever
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926); // standard CRC-32 check value
});

test('PDF statement renders', async () => {
  const pdf = await toPdf(REPORT);
  assert.equal(pdf.slice(0, 5).toString(), '%PDF-');
  assert.ok(pdf.length > 1500);
});
