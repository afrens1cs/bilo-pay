const { test } = require('node:test');
const assert = require('node:assert/strict');
const A = require('../../src/lib/analytics');
const { validateExpense, validateTerms, parseAmountCents } = require('../../src/lib/expenseInput');

// Nairobi is UTC+3: a Nairobi wall-clock time → Date.
const nbo = (ymd, hm = '12:00') => new Date(`${ymd}T${hm}:00+03:00`);
const pay = (id, ymd, amount, extra = {}) => ({ id, status: 'success', source: 'stk_push', amount, createdAt: nbo(ymd), completedAt: nbo(ymd), receiptNumber: `R${id}`, ...extra });
const noNaN = (obj) => assert.ok(!/NaN|Infinity/.test(JSON.stringify(obj)), 'no NaN/Infinity in output');

// ── money ──
test('toCents: exact cents from numbers and numeric strings', () => {
  assert.equal(A.toCents('1234.50'), 123450);
  assert.equal(A.toCents('0.1'), 10);
  assert.equal(A.toCents(0.29), 29); // 0.29 * 100 = 28.999… in floats
  assert.equal(A.toCents(1), 100);
  assert.equal(A.toCents('7'), 700);
  assert.equal(A.toCents(null), 0);
  assert.equal(A.toCents('abc'), 0);
  assert.equal(parseAmountCents('12,500.5'), 1250050);
  assert.equal(parseAmountCents('KES 1,000'), 100000);
  assert.equal(parseAmountCents('-5'), null);
  assert.equal(parseAmountCents('1.234'), null);
});

// ── income ──
test('income: successful payments only, each receipt once, manual invoice payments added', () => {
  const ev = A.incomeEvents({
    payments: [
      pay('a', '2026-12-01', 1000),
      { ...pay('b', '2026-12-01', 1000), receiptNumber: 'ra' }, // same receipt as 'a' (case-insensitive) → once
      { id: 'c', status: 'failed', amount: 500, createdAt: nbo('2026-12-01') },
      { id: 'd', status: 'timed_out', amount: 500, createdAt: nbo('2026-12-01') },
      { id: 'e', status: 'pending', amount: 500, createdAt: nbo('2026-12-01') },
      { ...pay('f', '2026-12-02', 700), status: 'duplicate' },
      { ...pay('g', '2026-12-03', 300), paidAmount: 250 }, // confirmed amount wins
    ],
    ledger: [
      { invoiceId: 'i1', id: 'stk_1', method: 'mpesa', amount: 1000, createdAt: nbo('2026-12-01') }, // already a transaction
      { invoiceId: 'i2', id: 'm1', method: 'cash', amount: 400, createdAt: nbo('2026-12-04') },
    ],
  });
  assert.deepEqual(ev.map((e) => [e.ymd, e.cents, e.kind]), [
    ['2026-12-01', 100000, 'payment'], ['2026-12-03', 25000, 'payment'], ['2026-12-04', 40000, 'manual'],
  ]);
});

test('a retried payment is one payment: failed attempt + successful retry = 1 success, 0 failed', () => {
  const rows = {
    payments: [
      { id: 'p1', status: 'failed', amount: 100, rootCheckoutId: 'p1', createdAt: nbo('2026-12-10', '09:00') },
      { ...pay('p2', '2026-12-10', 100), rootCheckoutId: 'p1', retryOf: 'p1', createdAt: nbo('2026-12-10', '09:05') },
      { id: 'p3', status: 'failed', amount: 50, rootCheckoutId: 'p3', createdAt: nbo('2026-12-11'), failureLabel: 'Cancelled by customer' },
      { id: 'p4', status: 'timed_out', amount: 50, rootCheckoutId: 'p4', createdAt: nbo('2026-12-11'), archivedAt: nbo('2026-12-12') },
    ],
  };
  const r = A.buildAnalytics(rows, { now: nbo('2026-12-17'), range: '30d' });
  assert.deepEqual({ s: r.outcomes.success, f: r.outcomes.failed, p: r.outcomes.pending }, { s: 1, f: 1, p: 0 });
  assert.equal(r.cards.collected.cents, 10000);
  assert.equal(r.cards.successRate.pct, 50);
  assert.equal(r.cards.failed.archived, 1);
  assert.deepEqual(r.cards.failed.topReasons, [{ label: 'Cancelled by customer', count: 1 }]);
});

test('refunds reduce collected on the day they complete', () => {
  const r = A.buildAnalytics({
    payments: [pay('a', '2026-12-01', 1000)],
    refunds: [{ amount: 200, status: 'completed', completedAt: nbo('2026-12-05') }, { amount: 999, status: 'pending', createdAt: nbo('2026-12-05') }],
  }, { now: nbo('2026-12-17'), range: '30d' });
  assert.equal(r.cards.collected.cents, 80000);
  assert.equal(r.cards.collected.refundCents, 20000);
});

// ── time zone and boundaries ──
test('Nairobi day boundaries: 00:30 on 1 Jan Nairobi (21:30 UTC on 31 Dec) is next year', () => {
  const rows = { payments: [
    { ...pay('late', '2026-12-31'), createdAt: new Date('2026-12-31T20:59:00Z'), completedAt: new Date('2026-12-31T20:59:00Z'), amount: 100 }, // 23:59 Nairobi
    { ...pay('ny', '2027-01-01'), createdAt: new Date('2026-12-31T21:30:00Z'), completedAt: new Date('2026-12-31T21:30:00Z'), amount: 200 },  // 00:30 Nairobi
  ] };
  const r = A.buildAnalytics(rows, { now: new Date('2027-01-01T05:00:00Z'), range: '7d' });
  assert.equal(r.today, '2027-01-01');
  const byDay = Object.fromEntries(r.series.map((b) => [b.key, b.collectedCents]));
  assert.equal(byDay['2026-12-31'], 10000);
  assert.equal(byDay['2027-01-01'], 20000);
  // Year-to-date (new year) only has the 00:30 payment.
  assert.equal(r.projections.year.income.soFarCents, 20000);
  assert.equal(r.projections.month.from, '2027-01-01');
  assert.equal(r.surplus.year.from, '2027-01-01');
});

test('ranges: day, week and month buckets cover exactly the labelled window', () => {
  const today = '2026-12-17';
  const w7 = A.rangeWindow('7d', today);
  assert.deepEqual([w7.from, w7.to], ['2026-12-11', '2026-12-17']);
  assert.equal(A.makeBuckets(w7).length, 7);
  assert.equal(A.makeBuckets(A.rangeWindow('30d', today)).length, 30);
  const w90 = A.rangeWindow('90d', today);
  const b90 = A.makeBuckets(w90);
  assert.equal(b90[0].start, w90.from);
  assert.equal(b90.at(-1).end, today);
  assert.equal(b90.length, 13);
  const w1y = A.rangeWindow('1y', today);
  assert.equal(w1y.from, '2026-01-01');
  const b1y = A.makeBuckets(w1y);
  assert.equal(b1y.length, 12);
  assert.equal(b1y.at(-1).end, today);
  assert.equal(A.rangeWindow('1y', '2027-02-15').from, '2026-03-01');
  assert.equal(w7.label, '11 Dec – 17 Dec 2026');
  assert.equal(A.rangeWindow('7d', '2027-01-03').label, '28 Dec 2026 – 3 Jan 2027');
  assert.equal(A.rangeWindow('bogus', today).range, '30d');
});

test('month helpers handle leap years and month ends', () => {
  assert.equal(A.monthEnd('2028-02-10'), '2028-02-29');
  assert.equal(A.monthEnd('2027-02-10'), '2027-02-28');
  assert.equal(A.monthEnd('2026-12-31'), '2026-12-31');
  assert.equal(A.addMonths('2026-12-01', 1), '2027-01-01');
  assert.equal(A.addMonths('2026-01-01', -1), '2025-12-01');
});

// ── expenses ──
test('recurring expenses: weekly, monthly (month-end clamp), yearly, termly, end date inclusive', () => {
  const D = (e, from, to, terms) => A.expenseDates({ amountCents: 100, ...e }, from, to, terms);
  assert.deepEqual(D({ spentOn: '2026-12-01', recurrence: 'none' }, '2026-12-01', '2026-12-31'), ['2026-12-01']);
  assert.deepEqual(D({ spentOn: '2026-11-30', recurrence: 'none' }, '2026-12-01', '2026-12-31'), []);
  assert.deepEqual(D({ spentOn: '2026-12-01', recurrence: 'weekly' }, '2026-12-10', '2026-12-31'), ['2026-12-15', '2026-12-22', '2026-12-29']);
  assert.deepEqual(D({ spentOn: '2027-01-31', recurrence: 'monthly' }, '2027-01-01', '2027-04-30'), ['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
  assert.deepEqual(D({ spentOn: '2025-06-15', recurrence: 'yearly' }, '2026-01-01', '2027-12-31'), ['2026-06-15', '2027-06-15']);
  assert.deepEqual(D({ spentOn: '2026-01-05', recurrence: 'monthly', recursUntil: '2026-03-05' }, '2026-01-01', '2026-12-31'), ['2026-01-05', '2026-02-05', '2026-03-05']);
  const terms = [{ startsOn: '2027-01-06' }, { startsOn: '2027-04-28' }, { startsOn: '2027-08-25' }];
  assert.deepEqual(D({ spentOn: '2026-12-01', recurrence: 'termly' }, '2027-01-01', '2027-12-31', terms), ['2027-01-06', '2027-04-28', '2027-08-25']);
  assert.deepEqual(D({ spentOn: '2027-01-10', recurrence: 'termly' }, '2027-01-01', '2027-12-31'), ['2027-01-10', '2027-05-10', '2027-09-10']);
  // Long-running weekly expense jumps straight to the window.
  assert.deepEqual(D({ spentOn: '2000-01-03', recurrence: 'weekly' }, '2026-12-01', '2026-12-31'), ['2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28']); // Mondays
});

test('expense totals per range and deleted expenses ignored', () => {
  const r = A.buildAnalytics({
    payments: [pay('a', '2026-12-10', 5000)],
    expenses: [
      { id: 'e1', amountCents: 100000, category: 'Salaries', spentOn: '2026-11-25', recurrence: 'monthly' },
      { id: 'e2', amountCents: 5050, category: 'Utilities', spentOn: '2026-12-05', recurrence: 'none' },
      { id: 'e3', amountCents: 999999, category: 'Other', spentOn: '2026-12-06', recurrence: 'none', deletedAt: nbo('2026-12-07') },
    ],
  }, { now: nbo('2026-12-17'), range: '30d' });
  // 30d = 18 Nov – 17 Dec: salary on 25 Nov only (25 Dec is outside), utilities on 5 Dec.
  assert.equal(r.cards.expenses.cents, 105050);
  assert.equal(r.cards.surplus.cents, 500000 - 105050);
});

// ── invoices ──
test('ageing bands at their boundaries', () => {
  const inv = (id, due, bal) => ({ id, status: 'sent', amountDue: bal, amountPaid: 0, dueDate: due });
  const bands = A.ageing([
    inv('a', '2026-12-17', 100), inv('b', '2026-12-16', 100), inv('c', '2026-11-17', 100),
    inv('d', '2026-11-16', 100), inv('e', '2026-09-18', 100), inv('f', '2026-09-17', 100),
    { id: 'g', status: 'paid', amountDue: 100, amountPaid: 100, dueDate: '2026-01-01' },
    { id: 'h', status: 'partial', amountDue: 100, amountPaid: 60, dueDate: '2026-12-20' },
  ], '2026-12-17');
  const by = Object.fromEntries(bands.map((b) => [b.key, [b.count, b.cents]]));
  assert.deepEqual(by.current, [2, 14000]);   // due today + 40 left on h
  assert.deepEqual(by['1_30'], [2, 20000]);   // 1 and 30 days late
  assert.deepEqual(by['31_60'], [1, 10000]);  // 31
  assert.deepEqual(by['61_90'], [1, 10000]);  // 90
  assert.deepEqual(by['90_plus'], [1, 10000]); // 91
});

// ── empty data ──
test('empty data: zeros, clear reasons, no numbers invented', () => {
  const r = A.buildAnalytics({}, { now: nbo('2026-12-17'), range: '7d' });
  noNaN(r);
  assert.equal(r.cards.collected.cents, 0);
  assert.equal(r.cards.expenses.available, false);
  assert.equal(r.cards.surplus.available, false);
  assert.equal(r.cards.successRate.available, false);
  assert.equal(r.cards.outstanding.cents, 0);
  assert.equal(r.projections.month.income.available, false);
  assert.match(r.projections.month.income.reason, /successful payments/);
  assert.equal(r.projections.month.expenses.available, false);
  assert.equal(r.projections.year.surplus.available, false);
  assert.equal(r.surplus.month.projected, false);
  assert.ok(r.surplus.month.reason);
  assert.equal(r.series.length, 7);
});

// ── projections ──
function history({ today = '2026-12-17', days = 120, perDay = 1000 } = {}) {
  const payments = [];
  for (let i = 1; i <= days; i++) {
    const d = new Date(nbo(today).getTime() - i * 86400000).toISOString().slice(0, 10);
    payments.push(pay(`h${i}`, d, perDay));
  }
  // Six invoices due 40–90 days ago, paid in full on their due dates.
  const invoices = []; const ledger = [];
  for (let i = 0; i < 6; i++) {
    const due = new Date(nbo(today).getTime() - (40 + i * 10) * 86400000).toISOString().slice(0, 10);
    invoices.push({ id: `old${i}`, status: 'paid', amountDue: 5000, amountPaid: 5000, dueDate: due });
    ledger.push({ invoiceId: `old${i}`, id: `l${i}`, method: 'mpesa', amount: 5000, createdAt: nbo(due) });
  }
  return { payments, invoices, ledger };
}

test('projection: collected so far + expected receipts; scenarios ordered; surplus = income − expenses', () => {
  const h = history();
  h.invoices.push({ id: 'open1', status: 'sent', amountDue: 20000, amountPaid: 0, dueDate: '2026-12-24' });
  h.expenses = [
    { id: 'x1', amountCents: 2000000, category: 'Salaries', spentOn: '2026-06-28', recurrence: 'monthly' },
    { id: 'x2', amountCents: 300000, category: 'Food & catering', spentOn: '2026-12-01', recurrence: 'none' },
  ];
  const r = A.buildAnalytics(h, { now: nbo('2026-12-17'), range: '30d' });
  noNaN(r);
  const m = r.projections.month;
  assert.equal(m.income.available, true);
  // 17 days of KES 1,000 link payments so far this month (1–16 Dec).
  assert.equal(m.income.soFarCents, 16 * 100000);
  // Open invoice (fully collected historically, paid on due date) + 14 more days of link income.
  assert.equal(m.income.parts.invoices, 2000000);
  assert.ok(Math.abs(m.income.parts.link - 14 * 100000) <= 14 * 100000 * 0.05, `link ${m.income.parts.link}`);
  assert.ok(m.income.low <= m.income.expected && m.income.expected <= m.income.high);
  for (const b of [m.income, m.expenses, m.surplus]) for (const k of ['low', 'expected', 'high']) assert.equal(b[k] % 100, 0, `${k} is whole KES`);
  assert.equal(m.expenses.parts.recurring, 2000000); // salary on 28 Dec
  assert.ok(m.expenses.low <= m.expenses.expected && m.expenses.expected <= m.expenses.high);
  assert.equal(m.surplus.expected, m.income.expected - m.expenses.expected);
  assert.equal(m.surplus.low, m.income.low - m.expenses.high);
  assert.ok(m.assumptions.length >= 3);
  // Cumulative surplus: actual to today, projection from today, ends at the projected surplus.
  const pts = r.surplus.month.points;
  assert.equal(pts.length, 31);
  assert.ok(pts.find((p) => p.date === '2026-12-17').actual !== undefined);
  assert.equal(pts.at(-1).actual, undefined);
  assert.equal(pts.at(-1).expected, m.surplus.expected);
});

test('projection on the last day of the month/year: nothing left to project', () => {
  const h = history({ today: '2026-12-31' });
  h.expenses = [{ id: 'x', amountCents: 10000, category: 'Rent', spentOn: '2026-12-31', recurrence: 'monthly' }];
  const r = A.buildAnalytics(h, { now: nbo('2026-12-31', '23:59'), range: '7d' });
  for (const k of ['month', 'year']) {
    const p = r.projections[k];
    assert.equal(p.to, '2026-12-31');
    assert.equal(p.income.expected, p.income.soFarCents, k);
    assert.equal(p.expenses.expected, p.expenses.soFarCents, k);
  }
});

test('too little history: income projection withheld with the reason', () => {
  const h = history({ days: 20 });
  h.expenses = [{ id: 'x', amountCents: 10000, category: 'Rent', spentOn: '2026-12-01', recurrence: 'monthly' }];
  const r = A.buildAnalytics(h, { now: nbo('2026-12-17'), range: '30d' });
  assert.equal(r.projections.month.income.available, false);
  assert.match(r.projections.month.income.reason, /21 days of payment history \(need 60\)/);
  assert.equal(r.projections.month.expenses.available, true);
  assert.equal(r.projections.month.surplus.available, false);
});

test('school terms: term-start peak days project more than holiday days', () => {
  // Past term: 1 Sep – 30 Nov 2026. Heavy payments in its first 2 weeks.
  const payments = [];
  let n = 0;
  for (let d = new Date('2026-08-01T09:00:00Z'); d <= new Date('2026-12-16T09:00:00Z'); d = new Date(d.getTime() + 86400000)) {
    const ymd = d.toISOString().slice(0, 10);
    const amount = ymd >= '2026-09-01' && ymd <= '2026-09-14' ? 10000 : 500;
    payments.push(pay(`t${n++}`, ymd, amount));
  }
  const terms = [
    { name: 'Term 3 2026', startsOn: '2026-09-01', endsOn: '2026-11-30' },
    { name: 'Term 1 2027', startsOn: '2027-01-05', endsOn: '2027-04-01' },
  ];
  const withTerms = A.buildAnalytics({ payments, terms }, { now: nbo('2026-12-17'), range: '90d' });
  const without = A.buildAnalytics({ payments }, { now: nbo('2026-12-17'), range: '90d' });
  // December is holiday: with terms the rest of December projects at the
  // holiday rate (~500/day), not the all-days average.
  assert.ok(withTerms.projections.month.income.parts.link < without.projections.month.income.parts.link);
  // The year-end window doesn't reach Term 1 2027 (starts 5 Jan): same holiday logic.
  assert.ok(withTerms.projections.month.assumptions.some((a) => /first 2 weeks of a term/.test(a)));
  assert.ok(without.projections.month.assumptions.some((a) => /add school terms/.test(a)));
  // Day kinds.
  const T = A.normTerms(terms);
  assert.equal(A.dayKind('2027-01-05', T), 'peak');
  assert.equal(A.dayKind('2027-01-19', T), 'term');
  assert.equal(A.dayKind('2026-12-20', T), 'holiday');
});

test('upcoming term fees are estimated from the previous term when not yet invoiced', () => {
  const h = history({ today: '2027-01-02', days: 150 });
  // Previous term's invoices (issued around its start, due 14 days later), all paid.
  for (let i = 0; i < 4; i++) {
    h.invoices.push({ id: `t3_${i}`, status: 'paid', amountDue: 10000, amountPaid: 10000, issueDate: '2026-08-25', dueDate: '2026-09-08' });
    h.ledger.push({ invoiceId: `t3_${i}`, id: `t3l${i}`, method: 'mpesa', amount: 10000, createdAt: nbo('2026-09-08') });
  }
  h.terms = [
    { name: 'Term 3 2026', startsOn: '2026-09-01', endsOn: '2026-11-27' },
    { name: 'Term 1 2027', startsOn: '2027-01-05', endsOn: '2027-04-02' },
  ];
  const r = A.buildAnalytics(h, { now: nbo('2027-01-02'), range: '30d' });
  // KES 40,000 billed last term × 100% collected, due 19 Jan: inside both windows.
  assert.equal(r.projections.month.income.parts.upcomingTerms, 4000000);
  assert.equal(r.projections.year.income.parts.upcomingTerms, 4000000);
  assert.ok(r.projections.month.assumptions.some((a) => /Term 1 2027 fees .* estimated from Term 3 2026/.test(a)));
  // Once the term is invoiced, the open invoices count instead (no double count).
  h.invoices.push({ id: 'new', status: 'sent', amountDue: 10000, amountPaid: 0, issueDate: '2027-01-01', dueDate: '2027-01-19' });
  const r2 = A.buildAnalytics(h, { now: nbo('2027-01-02'), range: '30d' });
  assert.equal(r2.projections.month.income.parts.upcomingTerms, 0);
  assert.equal(r2.projections.month.income.parts.invoices, 1000000);
});

// ── validation ──
test('validateExpense and validateTerms', () => {
  const ok = validateExpense({ amount: '12,500', category: ' Salaries ', date: '01/12/2026', recurrence: 'Monthly', until: '2027-12-31', note: 'Staff' }, { today: '2026-12-17' });
  assert.deepEqual(ok.value, { amountCents: 1250000, category: 'Salaries', spentOn: '2026-12-01', recurrence: 'monthly', recursUntil: '2027-12-31', note: 'Staff' });
  const bad = validateExpense({ amount: '0', category: '', date: '2026-02-30', recurrence: 'daily' }, { today: '2026-12-17' });
  assert.deepEqual(Object.keys(bad.errors).sort(), ['amount', 'category', 'recurrence', 'spentOn']);
  assert.ok(validateExpense({ amount: 5, category: 'x', date: '2026-12-01', until: '2027-01-01' }).errors.recursUntil);
  assert.ok(validateExpense({ amount: 5, category: 'x', date: '2026-12-01', recurrence: 'weekly', until: '2026-11-01' }).errors.recursUntil);
  assert.ok(validateExpense({ amount: 5, category: 'x', date: '2028-12-01' }, { today: '2026-12-17' }).errors.spentOn);

  assert.deepEqual(validateTerms([{ name: 'T2', startsOn: '2027-05-01', endsOn: '2027-08-01' }, { name: 'T1', startsOn: '2027-01-05', endsOn: '2027-04-01' }]).terms.map((t) => t.name), ['T1', 'T2']);
  assert.match(validateTerms([{ name: 'A', startsOn: '2027-01-05', endsOn: '2027-04-01' }, { name: 'B', startsOn: '2027-04-01', endsOn: '2027-06-01' }]).error, /overlap/);
  assert.match(validateTerms([{ name: 'A', startsOn: '2027-04-05', endsOn: '2027-04-01' }]).error, /before/);
  assert.ok(validateTerms('x').error);
});
