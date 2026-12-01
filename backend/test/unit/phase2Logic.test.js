// Phase 2 pure logic: invoice validation + server totals, dates, CSV parsing
// and import preview, reminder rules, customer totals, recurring schedules,
// opt-out tokens and SMS text.
process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:1';
// Pure-logic tests: config/db creates a lazy pool that never connects here.
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://unit-test@127.0.0.1:1/none';
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-bilohub';
process.env.APP_BASE_URL = 'https://pay.example';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { validateInvoiceDraft, sendChannels, toWholeKes } = require('../../src/lib/invoiceInput');
const { normalizeKePhone } = require('../../src/lib/phone');
const { nairobiYmd, toYmd, addDays, diffDays, nthRun, isYmd } = require('../../src/lib/dates');
const { parseCsv, csvCell } = require('../../src/lib/csv');
const { _previewImport } = require('../../src/services/csvImport');
const { normalizeRule, dueReminders, reminderSmsText } = require('../../src/services/reminders');
const { summarizeCustomer, customerIdFor, customerKey } = require('../../src/services/customers');
const { validateSchedule, nextOnOrAfter, runInvoiceId } = require('../../src/services/recurring');
const { makeToken, readToken } = require('../../src/services/optOut');
const { smsText } = require('../../src/services/sms');
const { invoiceSmsText } = require('../../src/services/invoiceDelivery');

const TODAY = '2026-11-28';
const draft = (o = {}) => ({ customerName: 'Jane Mwangi', customerEmail: 'Jane@Example.com', lineItems: [{ description: 'Term 1', amount: 5000 }], ...o });

// ── Invoice input ────────────────────────────────────────────────────────────
test('totals are computed on the server from whole-KES line items', () => {
  const { value, errors } = validateInvoiceDraft(draft({
    lineItems: [{ description: 'Tuition', amount: '12,000' }, { description: 'Bus', amount: 3500 }, { description: 'Sibling discount', amount: -1500 }],
    totalAmount: 1, amountDue: 1, // client totals are ignored
  }), { today: TODAY });
  assert.equal(errors, null);
  assert.equal(value.totalAmount, 14000);
  assert.equal(value.amountDue, 14000);
  assert.equal(value.parentEmail, 'jane@example.com');
  assert.equal(value.issueDate, TODAY);
});

test('decimal, zero, missing and oversized amounts are rejected', () => {
  for (const amount of [100.5, '99.99', 0, '', 'abc', null, 10_000_001]) {
    const { errors } = validateInvoiceDraft(draft({ lineItems: [{ description: 'x', amount }] }), { today: TODAY });
    assert.ok(errors?.['lineItems.0.amount'], `amount ${amount} should fail`);
  }
  assert.ok(validateInvoiceDraft(draft({ lineItems: [{ description: 'a', amount: 100 }, { description: 'b', amount: -200 }] }), { today: TODAY }).errors.lineItems);
  assert.ok(validateInvoiceDraft(draft({ lineItems: [] }), { today: TODAY }).errors.lineItems);
});

test('customer needs a name and an email or phone; phone is normalised', () => {
  assert.ok(validateInvoiceDraft(draft({ customerName: '  ' }), { today: TODAY }).errors.customerName);
  assert.ok(validateInvoiceDraft(draft({ customerEmail: '' }), { today: TODAY }).errors.customerEmail);
  assert.ok(validateInvoiceDraft(draft({ customerEmail: 'nope' }), { today: TODAY }).errors.customerEmail);
  assert.ok(validateInvoiceDraft(draft({ customerPhone: '12345' }), { today: TODAY }).errors.customerPhone);
  const { value } = validateInvoiceDraft(draft({ customerEmail: '', customerPhone: '0712 345 678' }), { today: TODAY });
  assert.equal(value.parentPhone, '254712345678');
  assert.equal(value.parentEmail, null);
});

test('dates: due date must be on or after the issue date', () => {
  assert.ok(validateInvoiceDraft(draft({ issueDate: '2026-12-01', dueDate: '2026-11-30' }), { today: TODAY }).errors.dueDate);
  assert.ok(validateInvoiceDraft(draft({ dueDate: '2026-02-30' }), { today: TODAY }).errors.dueDate);
  assert.equal(validateInvoiceDraft(draft({ dueDate: TODAY }), { today: TODAY }).errors, null);
});

test('minimum payment must be whole and not above the total', () => {
  assert.ok(validateInvoiceDraft(draft({ partialPaymentAllowed: true, minimumPayment: 6000 }), { today: TODAY }).errors.minimumPayment);
  assert.equal(validateInvoiceDraft(draft({ partialPaymentAllowed: true, minimumPayment: '2000' }), { today: TODAY }).value.minimumPayment, 2000);
  assert.equal(validateInvoiceDraft(draft({ partialPaymentAllowed: false, minimumPayment: 2000 }), { today: TODAY }).value.minimumPayment, null);
});

test('send channels: email by default, SMS only when asked and a phone exists', () => {
  assert.deepEqual(sendChannels(undefined, { parentEmail: 'a@b.co' }), { email: true, sms: false });
  assert.deepEqual(sendChannels({ sms: true }, { parentEmail: 'a@b.co' }), { email: true, sms: false });
  assert.deepEqual(sendChannels({ email: false, sms: true }, { parentPhone: '254712345678' }), { email: false, sms: true });
  assert.equal(toWholeKes('KES 1,200'), 1200);
});

test('phones: Kenyan formats normalise; others are rejected', () => {
  for (const p of ['0712345678', '+254712345678', '254712345678', '712345678', '0112 345 678']) assert.ok(normalizeKePhone(p), p);
  for (const p of ['0812345678', '25471234567', '+1 415 555 0100', '', null]) assert.equal(normalizeKePhone(p), null, String(p));
});

// ── Dates ────────────────────────────────────────────────────────────────────
test('dates are Nairobi calendar days', () => {
  assert.equal(nairobiYmd(new Date('2026-11-27T21:30:00Z')), '2026-11-28'); // 00:30 in Nairobi
  assert.equal(nairobiYmd(new Date('2026-11-27T20:59:00Z')), '2026-11-27');
  assert.equal(toYmd('2026-12-01'), '2026-12-01');
  assert.equal(addDays('2026-12-30', 3), '2027-01-02');
  assert.equal(diffDays('2026-11-25', TODAY), 3);
  assert.equal(isYmd('2026-02-29'), false);
});

test('monthly schedules keep the day, clamped to month end', () => {
  assert.deepEqual([0, 1, 2, 3].map((n) => nthRun('2027-01-31', 'month', 1, n)), ['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
  assert.equal(nthRun('2026-11-15', 'month', 3, 1), '2027-02-15');
  assert.equal(nthRun('2026-11-15', 'week', 2, 2), '2026-12-13');
  assert.equal(nthRun('2026-11-15', 'day', 10, 3), '2026-12-15');
});

// ── CSV ──────────────────────────────────────────────────────────────────────
test('CSV parser handles quotes, commas, CRLF, BOM and blank lines', () => {
  const rows = parseCsv('﻿name,amount\r\n"Mwangi, Jane","5,000"\r\n\r\n"He said ""hi""",10\n');
  assert.deepEqual(rows, [['name', 'amount'], ['Mwangi, Jane', '5,000'], ['He said "hi"', '10']]);
  assert.equal(csvCell('=SUM(A1)'), "'=SUM(A1)");
  assert.equal(csvCell('a,b'), '"a,b"');
});

test('import preview: row errors, grouping and server totals', () => {
  const csv = [
    'Name,Email,Phone,For,Description,Amount,Due date,Invoice',
    'Jane Mwangi,jane@example.com,,Term 1,Tuition,12000,05/12/2026,A',
    'Jane Mwangi,jane@example.com,,Term 1,Bus,3500,05/12/2026,A',
    'Otieno,,0712345678,,Tuition,9000,2026-12-05,',
    'No Contact,,,,Tuition,9000,,',
    'Bad Amount,b@example.com,,,Tuition,12.50,,',
  ].join('\n');
  const p = _previewImport(csv, { today: TODAY });
  assert.equal(p.invoices.length, 4);
  assert.equal(p.valid, 2);
  assert.equal(p.invalid, 2);
  assert.equal(p.totalAmount, 15500 + 9000);
  const jane = p.invoices.find((i) => i.name === 'Jane Mwangi');
  assert.deepEqual(jane.lines, [2, 3]);
  assert.equal(jane.total, 15500);
  assert.equal(jane.dueDate, '2026-12-05');
  assert.equal(p.invoices.find((i) => i.name === 'Otieno').phone, '•••• 5678'); // masked in the preview
  assert.ok(p.invoices.find((i) => i.name === 'Bad Amount').errors.length);
});

test('import preview refuses empty, huge, or column-less files', () => {
  assert.throws(() => _previewImport(''), /empty/);
  assert.throws(() => _previewImport('name,amount\nA,1'), /Missing column/);
  assert.throws(() => _previewImport('name,description,amount\nA,x,1'), /email or a phone/);
  const many = ['name,email,description,amount', ...Array.from({ length: 501 }, (_, i) => `N${i},n${i}@x.co,t,1`)].join('\n');
  assert.throws(() => _previewImport(many), /Too many rows/);
  assert.throws(() => _previewImport('name,email,description,amount\n' + 'x'.repeat(260 * 1024)), /too large/);
});

// ── Reminders ────────────────────────────────────────────────────────────────
const inv = (o = {}) => ({ id: 'inv1', invoiceNumber: 'BH-2026-0012', status: 'sent', amountDue: 14700, amountPaid: 0, dueDate: '2026-12-01', parentEmail: 'a@b.co', parentPhone: '254712345678', ...o });

test('legacy email-only rules still work; new rules carry channels', () => {
  assert.deepEqual(normalizeRule({ id: 'r1', enabled: true, when: 'before', days: 3, maxReminders: 1 }).channels, { email: true, sms: false });
  assert.equal(normalizeRule({ enabled: false, when: 'before', days: 3 }), null);
  assert.equal(normalizeRule({ enabled: true, when: 'after', days: 0 }), null);
  assert.equal(normalizeRule({ enabled: true, when: 'on', days: 99 }).days, 0);
  assert.equal(normalizeRule({ enabled: true, when: 'on', channels: { email: false, sms: false } }), null);
});

test('reminders fire on exactly the right day, per channel', () => {
  const rules = [
    { id: 'b3', enabled: true, when: 'before', days: 3, channels: { email: true, sms: false } },
    { id: 'on', enabled: true, when: 'on', channels: { email: true, sms: true } },
    { id: 'a7', enabled: true, when: 'after', days: 7, channels: { sms: true } },
  ];
  assert.deepEqual(dueReminders(rules, inv(), '2026-11-28').map((d) => `${d.rule.id}:${d.channel}`), ['b3:email']);
  assert.deepEqual(dueReminders(rules, inv(), '2026-12-01').map((d) => `${d.rule.id}:${d.channel}`), ['on:email', 'on:sms']);
  assert.deepEqual(dueReminders(rules, inv(), '2026-12-08').map((d) => `${d.rule.id}:${d.channel}`), ['a7:sms']);
  assert.deepEqual(dueReminders(rules, inv(), '2026-12-02'), []);
  // No phone -> no SMS; paid, cancelled or fully settled -> nothing.
  assert.deepEqual(dueReminders(rules, inv({ parentPhone: null }), '2026-12-01').map((d) => d.channel), ['email']);
  for (const o of [{ status: 'paid' }, { status: 'cancelled' }, { amountPaid: 14700, status: 'partial' }, { dueDate: null }]) {
    assert.deepEqual(dueReminders(rules, inv(o), '2026-12-01'), [], JSON.stringify(o));
  }
  // Partial payments are reminded for the balance.
  assert.equal(dueReminders(rules, inv({ status: 'partial', amountPaid: 4700 }), '2026-12-01').length, 2);
});

test('reminder SMS shows the balance and the short link', () => {
  const t = reminderSmsText({ bizName: 'Dance Centre Kenya', invoice: inv({ amountPaid: 4700 }), daysPastDue: 3 });
  assert.match(t, /KES 10,000/);
  assert.match(t, /was due 1 Dec/);
  assert.match(t, /https:\/\/pay\.example\/i\/inv1$/);
  assert.match(reminderSmsText({ bizName: 'X', invoice: inv(), daysPastDue: 0 }), /is due today/);
  assert.ok(t.length <= 160, `SMS is ${t.length} chars`);
  assert.match(invoiceSmsText({ bizName: 'X', invoice: inv() }), /KES 14,700, due 1 Dec/);
  assert.equal(smsText('It’s “done” — ok'), 'It\'s "done" - ok');
});

// ── Customers ────────────────────────────────────────────────────────────────
test('customer totals: paid, outstanding, overdue; cancelled not invoiced', () => {
  const s = summarizeCustomer([
    { amountDue: 10000, amountPaid: 10000, status: 'paid', dueDate: '2026-11-01', paidAt: new Date('2026-11-02') },
    { amountDue: 8000, amountPaid: 3000, status: 'partial', dueDate: '2026-11-20', lastPaymentAt: new Date('2026-11-21') },
    { amountDue: 5000, amountPaid: 0, status: 'sent', dueDate: '2026-12-10' },
    { amountDue: 4000, amountPaid: 0, status: 'cancelled', dueDate: '2026-11-01' },
  ], TODAY);
  assert.equal(s.totalInvoiced, 23000);
  assert.equal(s.totalPaid, 13000);
  assert.equal(s.outstanding, 10000);
  assert.equal(s.overdueCount, 1);
  assert.equal(s.openCount, 2);
  assert.equal(s.lastPaymentAt.toISOString(), '2026-11-21T00:00:00.000Z');
});

test('customer ids: keyed on email (case-insensitive), else phone; opaque', () => {
  const a = customerIdFor('biz1', { parentEmail: 'Jane@Example.com', parentPhone: '254700000001' });
  const b = customerIdFor('biz1', { parentEmail: 'jane@example.com' });
  assert.equal(a, b);
  assert.notEqual(a, customerIdFor('biz2', { parentEmail: 'jane@example.com' }));
  assert.equal(customerKey({ parentPhone: '254712345678' }), 'p:254712345678');
  assert.equal(customerIdFor('biz1', {}), null);
  assert.match(a, /^[a-f0-9]{24}$/);
  assert.ok(!a.includes('jane'));
});

// ── Recurring ────────────────────────────────────────────────────────────────
const sched = (o = {}) => ({
  template: { customerName: 'Jane', customerEmail: 'j@x.co', lineItems: [{ description: 'Monthly fee', amount: 4000 }] },
  interval: { unit: 'month', every: 1 }, startDate: '2026-12-01', ...o,
});

test('recurring schedules validate interval, dates and template', () => {
  const { value } = validateSchedule(sched(), { today: TODAY });
  assert.equal(value.template.amountDue, 4000);
  assert.equal(value.dueInDays, 7);
  assert.deepEqual(value.send, { email: true, sms: false });
  assert.ok(validateSchedule(sched({ startDate: '2026-11-01' }), { today: TODAY }).errors.startDate);
  assert.ok(validateSchedule(sched({ endDate: '2026-11-30' }), { today: TODAY }).errors.endDate);
  assert.ok(validateSchedule(sched({ interval: { unit: 'month', every: 13 } }), { today: TODAY }).errors.interval);
  assert.ok(validateSchedule(sched({ interval: { unit: 'year', every: 1 } }), { today: TODAY }).errors.interval);
  assert.ok(validateSchedule(sched({ template: { customerName: 'J', customerEmail: 'j@x.co', lineItems: [{ description: 'x', amount: 1.5 }] } }), { today: TODAY }).errors['lineItems.0.amount']);
});

test('resuming skips missed runs; run ids are deterministic', () => {
  const s = { startDate: '2026-08-31', interval: { unit: 'month', every: 1 }, runCount: 1 };
  assert.deepEqual(nextOnOrAfter(s, TODAY), { n: 3, date: '2026-11-30' }); // Sep 30, Oct 31 missed
  assert.equal(runInvoiceId('b', 's', '2026-12-01'), runInvoiceId('b', 's', '2026-12-01'));
  assert.notEqual(runInvoiceId('b', 's', '2026-12-01'), runInvoiceId('b', 's', '2027-01-01'));
});

// ── Opt-out links ────────────────────────────────────────────────────────────
test('stop-reminder tokens round-trip and can’t be forged or edited', () => {
  const t = makeToken({ businessId: 'biz1', customerId: 'c'.repeat(24), channel: 'email' });
  assert.deepEqual(readToken(t), { businessId: 'biz1', customerId: 'c'.repeat(24), channel: 'email' });
  const [payload, sig] = t.split('.');
  const forged = Buffer.from(JSON.stringify({ b: 'biz2', c: 'c'.repeat(24), ch: 'email' })).toString('base64url');
  assert.equal(readToken(`${forged}.${sig}`), null);
  assert.equal(readToken(`${payload}.${'0'.repeat(sig.length)}`), null);
  assert.equal(readToken('garbage'), null);
});
