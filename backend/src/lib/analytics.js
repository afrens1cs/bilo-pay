// Profitability analytics for the merchant Overview. Pure: the route loads the
// rows, this module does every calculation, so it is unit-tested end to end.
//
// Rules
//  - Money is integer cents throughout (KES × 100). Inputs in KES are
//    converted once with toCents(); nothing here does float money maths.
//  - Days are Nairobi calendar days ('YYYY-MM-DD'; UTC+3, no DST).
//  - Income = successful payments only, each M-Pesa receipt counted once (a
//    retry is a new attempt: only the attempt that succeeded has money; a
//    duplicate C2B notice or a re-recorded receipt is never counted twice),
//    plus invoice payments the school recorded by hand (cash/bank), minus
//    completed refunds. Electronic invoice payments are already transactions.
//  - Payment outcomes are counted per payment "chain" (the first attempt and
//    its retries), so a retried payment is one payment, not several failures.
//    Archived failures are left out, as on the rest of the dashboard.
//  - Projections only appear when there is enough history; otherwise the
//    result says why, and the dashboard shows that instead of a number.

const { toYmd, addDays, diffDays, nthRun, isYmd } = require('./dates');

// ── Money ────────────────────────────────────────────────────────────────────

// KES (number or numeric string with up to 2 decimals) → integer cents.
function toCents(v) {
  if (v === null || v === undefined || v === '') return 0;
  const s = String(v).trim();
  const m = /^(-)?(\d+)(?:\.(\d{1,2})\d*)?$/.exec(s);
  if (m) {
    const cents = Number(m[2]) * 100 + Number((m[3] || '0').padEnd(2, '0'));
    return m[1] ? -cents : cents;
  }
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

// "KES 1,234" / "KES 1,234.50" from cents (assumption text only; the
// dashboard formats numbers itself).
function kesText(cents) {
  const neg = cents < 0;
  const abs = Math.abs(Math.round(cents));
  const whole = Math.floor(abs / 100).toLocaleString('en-KE');
  const frac = abs % 100;
  return `${neg ? '−' : ''}KES ${whole}${frac ? `.${String(frac).padStart(2, '0')}` : ''}`;
}

const sum = (xs, f = (x) => x) => xs.reduce((s, x) => s + f(x), 0);
// Cents rounded to whole shillings (for estimates).
const wholeKes = (cents) => Math.round(cents / 100) * 100;
const kesWhole = (cents) => kesText(wholeKes(cents));

// ── Calendar (Nairobi days as YYYY-MM-DD) ───────────────────────────────────

const monthStart = (ymd) => `${ymd.slice(0, 7)}-01`;
function monthEnd(ymd) {
  const [y, m] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}
const yearStart = (ymd) => `${ymd.slice(0, 4)}-01-01`;
const yearEnd = (ymd) => `${ymd.slice(0, 4)}-12-31`;
function addMonths(ymd, n) {
  const [y, m] = ymd.split('-').map(Number);
  const total = (m - 1) + n;
  const year = y + Math.floor(total / 12);
  const month = ((total % 12) + 12) % 12;
  return `${year}-${String(month + 1).padStart(2, '0')}-01`;
}
const inRange = (ymd, from, to) => !!ymd && ymd >= from && ymd <= to;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function dayLabel(ymd, withYear = true) {
  const [y, m, d] = ymd.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]}${withYear ? ` ${y}` : ''}`;
}
function spanLabel(from, to) {
  if (from === to) return dayLabel(from);
  return `${dayLabel(from, from.slice(0, 4) !== to.slice(0, 4))} – ${dayLabel(to)}`;
}

// ── Ranges and buckets ──────────────────────────────────────────────────────

const RANGES = {
  '7d':  { name: 'Last 7 days', bucket: 'day' },
  '30d': { name: 'Last 30 days', bucket: 'day' },
  '90d': { name: 'Last 90 days', bucket: 'week' },
  '1y':  { name: 'Last 12 months', bucket: 'month' },
};

function rangeWindow(range, today) {
  const r = RANGES[range] || RANGES['30d'];
  const key = RANGES[range] ? range : '30d';
  const from = key === '1y' ? addMonths(monthStart(today), -11)
    : addDays(today, -({ '7d': 7, '30d': 30, '90d': 90 }[key] - 1));
  return { range: key, from, to: today, bucket: r.bucket, name: r.name, label: spanLabel(from, today) };
}

// Consecutive buckets covering [from, to]: days, 7-day weeks from `from`
// (the last one may be shorter), or calendar months (the first/last clipped).
function makeBuckets({ from, to, bucket }) {
  const out = [];
  if (bucket === 'day') {
    for (let d = from; d <= to; d = addDays(d, 1)) out.push({ key: d, start: d, end: d, label: dayLabel(d, false), short: dayLabel(d, false) });
  } else if (bucket === 'week') {
    for (let s = from; s <= to; s = addDays(s, 7)) {
      const e = addDays(s, 6) < to ? addDays(s, 6) : to;
      out.push({ key: s, start: s, end: e, label: `${dayLabel(s, false)}–${dayLabel(e, false)}`, short: dayLabel(s, false) });
    }
  } else {
    for (let s = from; s <= to; s = addMonths(s, 1)) {
      const e = monthEnd(s) < to ? monthEnd(s) : to;
      const [y, m] = s.split('-').map(Number);
      // Axis label: "Jan", with the year on January and on the first bar ("Mar ’26").
      const short = m === 1 || s === from ? `${MONTHS[m - 1]} ’${String(y).slice(2)}` : MONTHS[m - 1];
      out.push({ key: s.slice(0, 7), start: s, end: e, label: `${MONTHS[m - 1]} ${y}`, short });
    }
  }
  return out;
}
function bucketIndex(buckets, ymd) {
  // Buckets are sorted and contiguous: binary search.
  let lo = 0; let hi = buckets.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ymd < buckets[mid].start) hi = mid - 1;
    else if (ymd > buckets[mid].end) lo = mid + 1;
    else return mid;
  }
  return -1;
}

// ── Income ──────────────────────────────────────────────────────────────────

const ELECTRONIC = new Set(['mpesa', 'c2b', 'pesapal', 'card', 'stripe']);
const isManualMethod = (m) => !!m && !ELECTRONIC.has(String(m).toLowerCase());
const receiptKey = (r) => (r ? `r:${String(r).trim().toUpperCase()}` : null);

// Every income event, once: { ymd, cents, kind: 'payment'|'manual', link: bool }.
function incomeEvents({ payments = [], ledger = [] }) {
  const seen = new Set();
  const out = [];
  for (const t of payments) {
    if (t.status !== 'success') continue;
    const key = receiptKey(t.receiptNumber) || `t:${t.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const cents = toCents(t.paidAmount ?? t.amount);
    const ymd = toYmd(t.completedAt || t.createdAt);
    if (cents <= 0 || !ymd) continue;
    out.push({ ymd, cents, kind: 'payment', link: !t.invoiceId });
  }
  for (const p of ledger) {
    if (!isManualMethod(p.method)) continue; // electronic ones are transactions above
    const key = receiptKey(p.receiptNumber) || `l:${p.invoiceId}:${p.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const cents = toCents(p.amount);
    const ymd = toYmd(p.createdAt);
    if (cents <= 0 || !ymd) continue;
    out.push({ ymd, cents, kind: 'manual', link: false });
  }
  return out;
}

// Completed refunds, dated when completed: { ymd, cents } (positive cents).
function refundEvents(refunds = []) {
  return refunds
    .filter((r) => r.status === 'completed')
    .map((r) => ({ ymd: toYmd(r.completedAt || r.updatedAt || r.createdAt), cents: toCents(r.amount) }))
    .filter((r) => r.ymd && r.cents > 0);
}

// ── Expenses ────────────────────────────────────────────────────────────────

const MAX_OCCURRENCES = 2000;

// Dates an expense applies on, within [from, to]. Recurring expenses repeat
// from spent_on until recurs_until (inclusive) or forever. "Termly" repeats on
// each school term's start date; without terms, every 4 months.
function expenseDates(e, from, to, terms = []) {
  const start = toYmd(e.spentOn);
  if (!start) return [];
  const until = e.recursUntil ? toYmd(e.recursUntil) : null;
  const last = until && until < to ? until : to;
  if (e.recurrence === 'none' || !e.recurrence) return inRange(start, from, to) ? [start] : [];
  if (start > last) return [];
  const out = [];
  if (e.recurrence === 'termly' && terms.length) {
    if (inRange(start, from, last)) out.push(start);
    for (const t of terms) {
      const d = toYmd(t.startsOn);
      if (d && d > start && inRange(d, from, last)) out.push(d);
    }
    return out;
  }
  const step = { weekly: ['day', 7], monthly: ['month', 1], yearly: ['month', 12], termly: ['month', 4] }[e.recurrence];
  if (!step) return [];
  const [unit, every] = step;
  // Jump close to `from` instead of walking from the first date.
  let n = 0;
  if (start < from) {
    n = unit === 'day'
      ? Math.max(0, Math.floor(diffDays(start, from) / every) - 1)
      : Math.max(0, Math.floor(((+from.slice(0, 4) - +start.slice(0, 4)) * 12 + (+from.slice(5, 7) - +start.slice(5, 7))) / every) - 1);
  }
  for (let i = 0; i < MAX_OCCURRENCES; i++, n++) {
    const d = nthRun(start, unit, every, n);
    if (d > last) break;
    if (d >= from) out.push(d);
  }
  return out;
}

// Expense occurrences in [from, to]: { ymd, cents, recurring, category }.
function expenseEvents(expenses, from, to, terms) {
  const out = [];
  for (const e of expenses) {
    if (e.deletedAt) continue;
    const cents = Number(e.amountCents);
    if (!Number.isSafeInteger(cents) || cents <= 0) continue;
    for (const ymd of expenseDates(e, from, to, terms)) {
      out.push({ ymd, cents, recurring: e.recurrence !== 'none', category: e.category });
    }
  }
  return out;
}

// ── Payment chains (outcomes, success rate, failures) ───────────────────────

const isArchivedFailure = (t) => !!t.archivedAt && ['failed', 'timed_out'].includes(t.status);

// One entry per payment chain: { ymd, outcome: success|pending|failed, archived, reason }.
function paymentChains(payments = []) {
  const groups = new Map();
  for (const t of payments) {
    if (t.status === 'duplicate') continue;
    const k = t.rootCheckoutId || t.retryOf || t.id;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(t);
  }
  const out = [];
  for (const attempts of groups.values()) {
    attempts.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    const first = attempts[0];
    const last = attempts[attempts.length - 1];
    const ymd = toYmd(first.createdAt);
    if (!ymd) continue;
    let outcome = 'failed';
    if (attempts.some((a) => a.status === 'success')) outcome = 'success';
    else if (attempts.some((a) => a.status === 'pending')) outcome = 'pending';
    const archived = outcome === 'failed' && attempts.every(isArchivedFailure);
    const reason = outcome === 'failed'
      ? (last.status === 'timed_out' ? 'Timed out (no answer from M-Pesa)' : (last.failureLabel || last.resultDesc || 'Payment not completed'))
      : null;
    out.push({ ymd, outcome, archived, reason, attempts: attempts.length });
  }
  return out;
}

// ── Invoices ────────────────────────────────────────────────────────────────

const OPEN = new Set(['sent', 'partial']);
const CLOSED = new Set(['cancelled', 'void']);
const balanceCents = (inv) => Math.max(0, toCents(inv.amountDue) - toCents(inv.amountPaid));
function dueYmd(inv) {
  return toYmd(inv.dueDate) || (toYmd(inv.issueDate) ? addDays(toYmd(inv.issueDate), 7) : (toYmd(inv.createdAt) ? addDays(toYmd(inv.createdAt), 7) : null));
}
const issuedYmd = (inv) => toYmd(inv.issueDate) || toYmd(inv.createdAt);

const AGEING_BANDS = [
  { key: 'current', label: 'Not yet due', min: -Infinity, max: 0 },
  { key: '1_30', label: '1–30 days overdue', min: 1, max: 30 },
  { key: '31_60', label: '31–60 days overdue', min: 31, max: 60 },
  { key: '61_90', label: '61–90 days overdue', min: 61, max: 90 },
  { key: '90_plus', label: 'Over 90 days overdue', min: 91, max: Infinity },
];

function ageing(invoices, today) {
  const bands = AGEING_BANDS.map((b) => ({ key: b.key, label: b.label, count: 0, cents: 0 }));
  for (const inv of invoices) {
    if (!OPEN.has(inv.status)) continue;
    const bal = balanceCents(inv);
    if (bal <= 0) continue;
    const due = dueYmd(inv);
    const late = due ? diffDays(due, today) : 0;
    const i = AGEING_BANDS.findIndex((b) => late >= b.min && late <= b.max);
    bands[i].count += 1; bands[i].cents += bal;
  }
  return bands;
}

// How invoices get paid, learnt from invoices due at least 30 days ago:
//  rate  — share of the billed amount that was paid;
//  F(k)  — share of the paid amount that arrived by k days after the due date.
const MATURE_DAYS = 30;
const MIN_MATURE_INVOICES = 5;

function collectionModel(invoices, ledger, today) {
  const cutoff = addDays(today, -MATURE_DAYS);
  const mature = invoices.filter((inv) => !CLOSED.has(inv.status) && toCents(inv.amountDue) > 0 && dueYmd(inv) && dueYmd(inv) <= cutoff);
  if (mature.length < MIN_MATURE_INVOICES) {
    return { ok: false, n: mature.length, reason: `Only ${mature.length} invoice${mature.length === 1 ? '' : 's'} due 30+ days ago (need ${MIN_MATURE_INVOICES}) to learn how quickly invoices get paid` };
  }
  const byInvoice = new Map();
  for (const p of ledger) {
    if (!byInvoice.has(p.invoiceId)) byInvoice.set(p.invoiceId, []);
    byInvoice.get(p.invoiceId).push(p);
  }
  let billed = 0; let paid = 0;
  const lags = []; // [daysAfterDue, cents]
  for (const inv of mature) {
    const due = dueYmd(inv);
    const due$ = toCents(inv.amountDue);
    const paid$ = Math.min(due$, toCents(inv.amountPaid));
    billed += due$; paid += paid$;
    const entries = (byInvoice.get(inv.id) || []).filter((p) => toYmd(p.createdAt) && toCents(p.amount) > 0);
    if (entries.length) {
      for (const p of entries) lags.push([diffDays(due, toYmd(p.createdAt)), toCents(p.amount)]);
    } else if (paid$ > 0) {
      const when = toYmd(inv.paidAt) || toYmd(inv.lastPaymentAt) || toYmd(inv.updatedAt);
      if (when) lags.push([diffDays(due, when), paid$]);
    }
  }
  const rate = billed > 0 ? paid / billed : 0;
  lags.sort((a, b) => a[0] - b[0]);
  const lagTotal = sum(lags, (l) => l[1]);
  // F(k): weighted share of payments made by k days after due (step function).
  const F = (k) => {
    if (!lagTotal) return k >= 0 ? 1 : 0; // no timing data: assume paid on the due date
    if (k === -Infinity) return 0;
    let s = 0;
    for (const [lag, c] of lags) { if (lag <= k) s += c; else break; }
    return s / lagTotal;
  };
  const margin = Math.max(0.05, 1.5 * Math.sqrt((rate * (1 - rate)) / mature.length));
  const medianLag = lags.length ? lags[Math.floor(lags.length / 2)][0] : 0;
  return {
    ok: true, n: mature.length, rate, F, medianLag,
    low: Math.max(0, rate - margin), high: Math.min(1, rate + margin),
  };
}

// Expected cents of a balance due on `due` that arrive in (today, end],
// given it is unpaid today. x = days past due now, k = days past due at `end`.
function expectedFromDue(balance, due, today, end, model, rate) {
  if (!model?.ok || balance <= 0 || end <= today) return 0;
  const x = due ? diffDays(due, today) : 0;
  const k = due ? diffDays(due, end) : 0;
  const Fx = model.F(x);
  if (Fx >= 1) return 0; // history says it would have been paid by now: don't count on it
  const p = (model.F(k) - Fx) / (1 - Fx);
  return Math.round(balance * rate * Math.max(0, p));
}

function scheduleRuns(s, today, end) {
  const out = [];
  if (!s.active || s.status === 'ended' || !isYmd(String(s.nextRunDate || ''))) return out;
  const unit = s.interval?.unit || s.intervalUnit;
  const every = s.interval?.every || s.intervalEvery;
  if (!unit || !every) return out;
  const startRun = toYmd(s.startDate) || s.nextRunDate;
  for (let n = 0; n < 400; n++) {
    const d = nthRun(startRun, unit, every, n);
    if (d > end || (s.endDate && d > toYmd(s.endDate))) break;
    if (d >= s.nextRunDate && d > today) out.push(d);
  }
  return out;
}
const templateCents = (t) => sum((t?.lineItems || []), (i) => toCents(i.amount)) - toCents(t?.discountApplied || 0);

// ── School terms ────────────────────────────────────────────────────────────

const PEAK_DAYS = 14; // the first two weeks of a term are the fee-payment peak

function normTerms(terms = []) {
  return terms
    .map((t) => ({ name: t.name, start: toYmd(t.startsOn), end: toYmd(t.endsOn) }))
    .filter((t) => t.start && t.end && t.end >= t.start)
    .sort((a, b) => a.start.localeCompare(b.start));
}
function dayKind(ymd, terms) {
  for (const t of terms) {
    if (ymd >= t.start && ymd <= t.end) return diffDays(t.start, ymd) < PEAK_DAYS ? 'peak' : 'term';
  }
  return 'holiday';
}

// ── Projection ──────────────────────────────────────────────────────────────

const MIN_HISTORY_DAYS = 60;
const MIN_SUCCESSES = 10;
const VAR_WINDOW_DAYS = 90;
const MIN_EXPENSE_HISTORY_DAYS = 30;

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))));
  return sorted[i];
}

// Everything the projection needs that doesn't depend on the period end.
function projectionContext(input, today) {
  const { income, invoices, ledger, expenses, schedules } = input;
  const terms = normTerms(input.terms);
  const firstIncome = income.reduce((m, e) => (!m || e.ymd < m ? e.ymd : m), null);
  const historyDays = firstIncome ? diffDays(firstIncome, today) + 1 : 0;
  const successes = income.length;

  const incomeReasons = [];
  if (successes < MIN_SUCCESSES) incomeReasons.push(`Only ${successes} successful payment${successes === 1 ? '' : 's'} so far (need ${MIN_SUCCESSES})`);
  if (historyDays < MIN_HISTORY_DAYS) incomeReasons.push(`Only ${historyDays} day${historyDays === 1 ? '' : 's'} of payment history (need ${MIN_HISTORY_DAYS})`);

  const model = collectionModel(invoices, ledger, today);

  // Payment-link income (not tied to an invoice): a daily rate per kind of day.
  const winStart = addDays(today, -Math.min(365, Math.max(1, historyDays)) + 1);
  const winDays = [];
  for (let d = winStart; d <= today; d = addDays(d, 1)) winDays.push(d);
  const linkByDay = new Map();
  for (const e of income) if (e.link && e.ymd >= winStart) linkByDay.set(e.ymd, (linkByDay.get(e.ymd) || 0) + e.cents);
  const totalLink = sum(winDays, (d) => linkByDay.get(d) || 0);
  const overallRate = winDays.length ? totalLink / winDays.length : 0;
  const rates = { peak: overallRate, term: overallRate, holiday: overallRate };
  const useTerms = terms.length > 0 && terms.some((t) => t.start <= today);
  if (useTerms) {
    for (const kind of ['peak', 'term', 'holiday']) {
      const days = winDays.filter((d) => dayKind(d, terms) === kind);
      if (days.length >= 7) rates[kind] = sum(days, (d) => linkByDay.get(d) || 0) / days.length;
    }
  }
  // Week-to-week spread → low/high multipliers.
  const weeks = [];
  for (let i = winDays.length; i >= 7; i -= 7) weeks.push(sum(winDays.slice(i - 7, i), (d) => linkByDay.get(d) || 0));
  weeks.sort((a, b) => a - b);
  const meanWeek = weeks.length ? sum(weeks) / weeks.length : 0;
  const linkSpread = meanWeek > 0
    ? { low: percentile(weeks, 0.25) / meanWeek, high: Math.max(1, percentile(weeks, 0.75) / meanWeek) }
    : { low: 1, high: 1 };

  // Expenses.
  const live = expenses.filter((e) => !e.deletedAt);
  const firstExpense = live.reduce((m, e) => { const d = toYmd(e.spentOn); return d && (!m || d < m) ? d : m; }, null);
  const expenseHistoryDays = firstExpense && firstExpense <= today ? diffDays(firstExpense, today) + 1 : 0;
  const varWindow = Math.min(VAR_WINDOW_DAYS, expenseHistoryDays);
  const oneOffRecent = varWindow > 0
    ? sum(live.filter((e) => e.recurrence === 'none' && inRange(toYmd(e.spentOn), addDays(today, -varWindow + 1), today)), (e) => Number(e.amountCents))
    : 0;
  const variableDaily = expenseHistoryDays >= MIN_EXPENSE_HISTORY_DAYS ? oneOffRecent / varWindow : null;

  return {
    terms, useTerms, rates, linkSpread, model, schedules: schedules || [],
    incomeOk: incomeReasons.length === 0, incomeReasons, historyDays,
    expensesOk: live.length > 0, expenseHistoryDays, variableDaily, live, input,
  };
}

// Future amounts in (today, end] for each scenario.
function futureBetween(ctx, today, end) {
  const { model, input } = ctx;
  const parts = { invoices: 0, recurring: 0, upcomingTerms: 0, link: 0 };
  const lowParts = { invoices: 0, recurring: 0, upcomingTerms: 0, link: 0 };
  const highParts = { invoices: 0, recurring: 0, upcomingTerms: 0, link: 0 };
  const notes = [];

  if (end > today) {
    // 1. Open invoices.
    for (const inv of input.invoices) {
      if (!OPEN.has(inv.status)) continue;
      const bal = balanceCents(inv);
      const due = dueYmd(inv);
      parts.invoices += expectedFromDue(bal, due, today, end, model, model.rate);
      lowParts.invoices += expectedFromDue(bal, due, today, end, model, model.low);
      highParts.invoices += expectedFromDue(bal, due, today, end, model, model.high);
    }
    // 2. Recurring invoices still to be issued.
    for (const s of ctx.schedules) {
      const amt = templateCents(s.template);
      if (amt <= 0) continue;
      for (const run of scheduleRuns(s, today, end)) {
        const due = addDays(run, Number(s.dueInDays ?? 7));
        const share = model.ok ? Math.max(0, model.F(diffDays(due, end))) : 0;
        parts.recurring += Math.round(amt * model.rate * share || 0);
        lowParts.recurring += Math.round(amt * (model.low || 0) * share || 0);
        highParts.recurring += Math.round(amt * (model.high || 0) * share || 0);
      }
    }
    // 3. Fees for terms starting before `end` that haven't been invoiced yet,
    //    estimated from the previous term's invoices.
    if (model.ok) {
      for (let i = 1; i < ctx.terms.length; i++) {
        const t = ctx.terms[i];
        if (!(t.start > today && t.start <= end)) continue;
        const near = input.invoices.some((inv) => !CLOSED.has(inv.status) && inRange(issuedYmd(inv), addDays(t.start, -45), addDays(t.start, 14)));
        if (near) continue;
        const prev = ctx.terms[i - 1];
        const prevInv = input.invoices.filter((inv) => !CLOSED.has(inv.status) && inRange(issuedYmd(inv), addDays(prev.start, -45), prev.end));
        const billed = sum(prevInv, (inv) => toCents(inv.amountDue));
        if (billed <= 0) continue;
        const offsets = prevInv.map((inv) => (dueYmd(inv) && issuedYmd(inv) ? diffDays(issuedYmd(inv), dueYmd(inv)) : 14)).sort((a, b) => a - b);
        const due = addDays(t.start, offsets[Math.floor(offsets.length / 2)] ?? 14);
        const share = Math.max(0, model.F(diffDays(due, end)));
        parts.upcomingTerms += Math.round(billed * model.rate * share);
        lowParts.upcomingTerms += Math.round(billed * model.low * share);
        highParts.upcomingTerms += Math.round(billed * model.high * share);
        notes.push(`${t.name} fees (from ${dayLabel(t.start)}) estimated from ${prev.name}’s invoices (${kesText(billed)} billed)`);
      }
    }
    // 4. Payment-link income, by kind of day (term peak / in term / holiday).
    let link = 0;
    for (let d = addDays(today, 1); d <= end; d = addDays(d, 1)) {
      link += ctx.useTerms ? ctx.rates[dayKind(d, ctx.terms)] : ctx.rates.term;
    }
    parts.link = Math.round(link);
    lowParts.link = Math.round(link * ctx.linkSpread.low);
    highParts.link = Math.round(link * ctx.linkSpread.high);
  }

  // Expenses: recurring occurrences + variable estimate.
  const recurring = end > today
    ? sum(expenseEvents(ctx.live.filter((e) => e.recurrence !== 'none'), addDays(today, 1), end, ctx.input.terms), (e) => e.cents)
    : 0;
  const days = Math.max(0, diffDays(today, end));
  const variable = ctx.variableDaily != null ? Math.round(ctx.variableDaily * days) : 0;

  // Estimates are whole shillings: cents would suggest false precision.
  const total = (p) => wholeKes(p.invoices + p.recurring + p.upcomingTerms + p.link);
  const wholeParts = Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, wholeKes(v)]));
  const varW = wholeKes(variable);
  return {
    income: { low: total(lowParts), expected: total(parts), high: total(highParts), parts: wholeParts },
    expenses: {
      low: recurring + wholeKes(variable * 0.75),
      expected: recurring + varW,
      high: recurring + wholeKes(variable * 1.25),
      parts: { recurring, variable: varW },
    },
    notes,
  };
}

function netByDay(input, from, to) {
  const m = new Map();
  const add = (ymd, c) => m.set(ymd, (m.get(ymd) || 0) + c);
  for (const e of input.income) if (inRange(e.ymd, from, to)) add(e.ymd, e.cents);
  for (const r of input.refunds) if (inRange(r.ymd, from, to)) add(r.ymd, -r.cents);
  for (const x of expenseEvents(input.expenses, from, to, input.terms)) add(x.ymd, -x.cents);
  return m;
}
const incomeIn = (input, from, to) => sum(input.income.filter((e) => inRange(e.ymd, from, to)), (e) => e.cents)
  - sum(input.refunds.filter((r) => inRange(r.ymd, from, to)), (r) => r.cents);
const expensesIn = (input, from, to) => sum(expenseEvents(input.expenses, from, to, input.terms), (e) => e.cents);

function projectPeriod(ctx, input, today, kind) {
  const from = kind === 'month' ? monthStart(today) : yearStart(today);
  const to = kind === 'month' ? monthEnd(today) : yearEnd(today);
  const label = `${kind === 'month' ? 'Month-end' : 'Year-end'} · ${dayLabel(to)}`;
  const f = futureBetween(ctx, today, to);
  const incomeSoFar = incomeIn(input, from, today);
  const expensesSoFar = expensesIn(input, from, today);

  const assumptions = [];
  if (ctx.model.ok) {
    assumptions.push(`${Math.round(ctx.model.rate * 100)}% of invoiced fees get paid (from ${ctx.model.n} invoices due 30+ days ago); low/high use ${Math.round(ctx.model.low * 100)}% / ${Math.round(ctx.model.high * 100)}%`);
    assumptions.push(`Timing follows past payments: half arrive within ${ctx.model.medianLag} day${Math.abs(ctx.model.medianLag) === 1 ? '' : 's'} of the due date`);
  } else {
    assumptions.push(`Open invoices not counted: ${ctx.model.reason}`);
  }
  if (ctx.useTerms) {
    assumptions.push(`Payment-link income per day: ${kesWhole(ctx.rates.peak)} in the first 2 weeks of a term, ${kesWhole(ctx.rates.term)} later in term, ${kesWhole(ctx.rates.holiday)} in holidays`);
  } else {
    assumptions.push(`Payment-link income continues at ${kesWhole(ctx.rates.term)} a day (add school terms in Settings to model term-start peaks)`);
  }
  assumptions.push(...f.notes);
  if (ctx.expensesOk) {
    assumptions.push(`Recurring expenses as entered: ${kesText(f.expenses.parts.recurring)} still to come`);
    assumptions.push(ctx.variableDaily != null
      ? `Other spending continues at ${kesWhole(ctx.variableDaily)} a day (last ${Math.min(VAR_WINDOW_DAYS, ctx.expenseHistoryDays)} days); low/high ±25%`
      : `Other spending not estimated: less than ${MIN_EXPENSE_HISTORY_DAYS} days of expense records`);
  }

  const income = ctx.incomeOk
    ? { available: true, soFarCents: incomeSoFar, low: incomeSoFar + f.income.low, expected: incomeSoFar + f.income.expected, high: incomeSoFar + f.income.high, parts: f.income.parts }
    : { available: false, soFarCents: incomeSoFar, reason: ctx.incomeReasons.join('. ') };
  const expenses = ctx.expensesOk
    ? { available: true, soFarCents: expensesSoFar, low: expensesSoFar + f.expenses.low, expected: expensesSoFar + f.expenses.expected, high: expensesSoFar + f.expenses.high, parts: f.expenses.parts }
    : { available: false, soFarCents: expensesSoFar, reason: 'No expenses recorded yet. Add expenses to project spending and surplus' };
  const surplus = income.available && expenses.available
    ? { available: true, low: income.low - expenses.high, expected: income.expected - expenses.expected, high: income.high - expenses.low }
    : { available: false, reason: [income.available ? null : income.reason, expenses.available ? null : expenses.reason].filter(Boolean).join('. ') };

  return { kind, from, to, label, income, expenses, surplus, assumptions };
}

// Cumulative surplus, actual to today and projected (low/expected/high) after.
function surplusSeries(ctx, input, today, kind) {
  const from = kind === 'month' ? monthStart(today) : yearStart(today);
  const to = kind === 'month' ? monthEnd(today) : yearEnd(today);
  const net = netByDay(input, from, today);
  const canProject = ctx.incomeOk && ctx.expensesOk;
  const points = [];
  let run = 0;
  const actualByDay = new Map();
  for (let d = from; d <= today; d = addDays(d, 1)) { run += net.get(d) || 0; actualByDay.set(d, run); }
  const actualToday = run;
  const ends = [];
  if (kind === 'month') for (let d = from; d <= to; d = addDays(d, 1)) ends.push(d);
  else for (let m = from; m <= to; m = addMonths(m, 1)) ends.push(monthEnd(m));
  for (const d of ends) {
    const p = { date: d, label: kind === 'month' ? dayLabel(d, false) : MONTHS[+d.slice(5, 7) - 1] };
    if (d <= today) p.actual = actualByDay.get(d);
    else if (kind === 'year' && monthStart(d) <= today) p.actual = actualToday; // current month so far
    if (canProject && d >= today) {
      const f = futureBetween(ctx, today, d);
      p.expected = actualToday + f.income.expected - f.expenses.expected;
      p.low = actualToday + f.income.low - f.expenses.high;
      p.high = actualToday + f.income.high - f.expenses.low;
    }
    points.push(p);
  }
  // Join the projection to the actual line at today.
  if (canProject) {
    const t = points.find((p) => p.date === today) || (kind === 'year' ? points.find((p) => monthStart(p.date) === monthStart(today)) : null);
    if (t) { t.expected ??= actualToday; t.low ??= actualToday; t.high ??= actualToday; }
  }
  return {
    kind, from, to, label: spanLabel(from, to), points, projected: canProject,
    reason: canProject ? null : [ctx.incomeOk ? null : ctx.incomeReasons.join('. '), ctx.expensesOk ? null : 'No expenses recorded yet'].filter(Boolean).join('. '),
  };
}

// ── Entry point ─────────────────────────────────────────────────────────────

// rows: { payments, ledger, refunds, invoices, expenses, terms, schedules }
// (camelCase DB rows; KES numerics as numbers or strings). Returns JSON-ready data.
function buildAnalytics(rows, { now = new Date(), range = '30d' } = {}) {
  const today = toYmd(now);
  const win = rangeWindow(range, today);
  const buckets = makeBuckets(win);

  const input = {
    income: incomeEvents(rows),
    refunds: refundEvents(rows.refunds),
    invoices: rows.invoices || [],
    ledger: rows.ledger || [],
    expenses: (rows.expenses || []).filter((e) => !e.deletedAt),
    terms: rows.terms || [],
    schedules: rows.schedules || [],
  };
  const hasExpenses = input.expenses.length > 0;

  // Range totals.
  const incomeRange = input.income.filter((e) => inRange(e.ymd, win.from, win.to));
  const grossCents = sum(incomeRange, (e) => e.cents);
  const refundCents = sum(input.refunds.filter((r) => inRange(r.ymd, win.from, win.to)), (r) => r.cents);
  const collectedCents = grossCents - refundCents;
  const expRange = expenseEvents(input.expenses, win.from, win.to, input.terms);
  const expensesCents = sum(expRange, (e) => e.cents);

  // Series per bucket.
  const series = buckets.map((b) => ({ key: b.key, label: b.label, short: b.short, start: b.start, end: b.end, collectedCents: 0, expensesCents: 0, success: 0, pending: 0, failed: 0 }));
  for (const e of incomeRange) { const i = bucketIndex(buckets, e.ymd); if (i >= 0) series[i].collectedCents += e.cents; }
  for (const r of input.refunds) { const i = bucketIndex(buckets, r.ymd); if (i >= 0) series[i].collectedCents -= r.cents; }
  for (const x of expRange) { const i = bucketIndex(buckets, x.ymd); if (i >= 0) series[i].expensesCents += x.cents; }

  // Outcomes per payment chain.
  const chains = paymentChains(rows.payments || []).filter((c) => inRange(c.ymd, win.from, win.to));
  const active = chains.filter((c) => !c.archived);
  const outcomes = { success: 0, pending: 0, failed: 0 };
  for (const c of active) {
    outcomes[c.outcome] += 1;
    const i = bucketIndex(buckets, c.ymd);
    if (i >= 0) series[i][c.outcome] += 1;
  }
  const decided = outcomes.success + outcomes.failed;
  const reasonCounts = new Map();
  for (const c of active) if (c.outcome === 'failed') reasonCounts.set(c.reason, (reasonCounts.get(c.reason) || 0) + 1);
  const topReasons = [...reasonCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([label, count]) => ({ label, count }));

  // Outstanding invoices (today).
  const ageingBands = ageing(input.invoices, today);
  const outstanding = ageingBands.reduce((s, b) => ({ count: s.count + b.count, cents: s.cents + b.cents }), { count: 0, cents: 0 });
  const overdue = ageingBands.filter((b) => b.key !== 'current').reduce((s, b) => ({ count: s.count + b.count, cents: s.cents + b.cents }), { count: 0, cents: 0 });

  const ctx = projectionContext(input, today);
  const rangeMeta = { range: win.range, name: win.name, from: win.from, to: win.to, label: win.label, bucket: win.bucket };
  const asOf = { date: today, label: `As of ${dayLabel(today)}` };

  return {
    currency: 'KES',
    timeZone: 'Africa/Nairobi',
    today,
    range: rangeMeta,
    cards: {
      collected: { cents: collectedCents, grossCents, refundCents, count: incomeRange.length, range: rangeMeta },
      expenses: hasExpenses
        ? { available: true, cents: expensesCents, count: expRange.length, range: rangeMeta }
        : { available: false, reason: 'No expenses recorded yet', range: rangeMeta },
      surplus: hasExpenses
        ? { available: true, cents: collectedCents - expensesCents, range: rangeMeta }
        : { available: false, reason: 'Add expenses to see your surplus', range: rangeMeta },
      outstanding: { cents: outstanding.cents, count: outstanding.count, overdueCents: overdue.cents, overdueCount: overdue.count, asOf },
      successRate: decided
        ? { available: true, pct: Math.round((outcomes.success / decided) * 1000) / 10, success: outcomes.success, failed: outcomes.failed, range: rangeMeta }
        : { available: false, reason: 'No completed payments in this period', range: rangeMeta },
      failed: { count: outcomes.failed, archived: chains.filter((c) => c.archived).length, topReasons, range: rangeMeta },
    },
    series,
    outcomes: { ...outcomes, range: rangeMeta },
    ageing: { bands: ageingBands, asOf },
    surplus: { month: surplusSeries(ctx, input, today, 'month'), year: surplusSeries(ctx, input, today, 'year') },
    projections: { month: projectPeriod(ctx, input, today, 'month'), year: projectPeriod(ctx, input, today, 'year') },
  };
}

module.exports = {
  buildAnalytics, toCents, kesText, rangeWindow, makeBuckets, incomeEvents, refundEvents,
  expenseDates, expenseEvents, paymentChains, ageing, collectionModel, expectedFromDue,
  monthStart, monthEnd, yearStart, yearEnd, addMonths, dayKind, normTerms, RANGES,
  MIN_HISTORY_DAYS, MIN_SUCCESSES,
};
