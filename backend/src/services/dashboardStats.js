// Chart data for the merchant Overview. Pure function over the same transactions
// the dashboard shows (the business's 20 newest transactions that aren't
// archived failures), so every total here matches the hero card exactly. Only
// status === 'success' counts as collected. Archived failures are not active
// failures: they are left out here and reported as `archived` (lib/txArchive).

const { reasonForKey } = require('../lib/mpesaResultCodes');
const { statusOf, amountOf, toDate, isCounted, summarizeTransactions } = require('../lib/txClassify');
const { isArchived, handlingFor } = require('../lib/txArchive');

const TZ = 'Africa/Nairobi';
const RANGES = [7, 30, 90];
const PER_DAY_DAYS = 7;
const ATTENTION_LIMIT = 4;

// YYYY-MM-DD in Nairobi time.
const dayKey = (date) => new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
}).format(date);

// The last `n` calendar days ending today (Nairobi), oldest first.
function lastDays(n, now) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) out.push(dayKey(new Date(now.getTime() - i * 86400000)));
  return [...new Set(out)];
}

// Counting rules shared with Reports (lib/txClassify) so the totals agree.
const MAX_RETRIES = 3;

function attentionReason(r) {
  if (r._status === 'pending') return 'Checking with M-Pesa';
  if (r.failureLabel) return r.failureLabel;
  return r.failureReason ? reasonForKey(r.failureReason).label : reasonForKey('unknown').label;
}

// Whether the merchant can press Retry (mirrors services/paymentRetry checks).
const canRetry = (r) => r._status === 'failed' && r.source === 'stk_push' && !!r.phoneEnc && !isArchived(r)
  && handlingFor(r).retry !== 'no'
  && (r.attempt || 1) <= MAX_RETRIES && !r.latestRetryId && !(r.retryCount > 0);

// `archivedCount`: the business's archived failures (all time), shown as a
// separate number. Any archived failure passed in is left out of the active
// figures too, so the result never depends on how the rows were queried.
function buildDashboardStats(allTxns, { now = new Date(), archivedCount = 0 } = {}) {
  const txns = allTxns.filter((t) => !isArchived(t));
  // A C2B notice for a payment the STK flow already recorded is a duplicate of
  // it: never counted, never shown.
  const rows = txns.filter(isCounted)
    .map((t) => ({ ...t, _status: statusOf(t), _date: toDate(t.createdAt) }));
  const success = rows.filter((r) => r._status === 'success');

  const sum = summarizeTransactions(txns);
  const totals = {
    count: rows.length,
    successCount: sum.collected.count,
    collected: sum.collected.amount,
  };

  const outcomes = { success: 0, pending: 0, failed: 0 };
  for (const r of rows) outcomes[r._status] += 1;

  // Collections per day, success only, for each range.
  const collections = {};
  const collectionsTotal = {};
  for (const n of RANGES) {
    const days = lastDays(n, now);
    const byDay = Object.fromEntries(days.map((d) => [d, 0]));
    for (const r of success) {
      if (!r._date) continue;
      const k = dayKey(r._date);
      if (k in byDay) byDay[k] += amountOf(r);
    }
    collections[n] = days.map((date) => ({ date, amount: byDay[date] }));
    collectionsTotal[n] = collections[n].reduce((s, d) => s + d.amount, 0);
  }

  // Payment counts per day by outcome, last 7 days.
  const perDayKeys = lastDays(PER_DAY_DAYS, now);
  const perDayMap = Object.fromEntries(perDayKeys.map((d) => [d, { day: d, success: 0, pending: 0, failed: 0 }]));
  for (const r of rows) {
    if (!r._date) continue;
    const k = dayKey(r._date);
    if (perDayMap[k]) perDayMap[k][r._status] += 1;
  }
  const perDay = perDayKeys.map((k) => perDayMap[k]);

  // Latest failed/pending payments. Phones are stored pre-masked; send only the last 4.
  const attention = rows
    .filter((r) => r._status !== 'success')
    .sort((a, b) => (b._date?.getTime() || 0) - (a._date?.getTime() || 0))
    .slice(0, ATTENTION_LIMIT)
    .map((r) => ({
      id: r.checkoutRequestId || r.transactionId || r.id || null,
      phoneLast4: String(r.phone || '').replace(/\D/g, '').slice(-4) || null,
      studentName: r.studentName || null,
      amount: amountOf(r),
      status: r.status === 'timed_out' ? 'timed_out' : r._status,
      reason: attentionReason(r),
      retryable: canRetry(r),
      // How to treat it (lib/txArchive): archive, retry / verify, settings flag.
      reasonKey: r._status === 'failed' ? handlingFor(r).reasonKey : null,
      archivable: r._status === 'failed',
      verifyBeforeRetry: r.status === 'timed_out',
      flag: r._status === 'failed' ? handlingFor(r).flag || null : null,
      createdAt: r._date ? r._date.toISOString() : null,
    }));

  // Rows without a date can't be placed on a timeline; say so rather than hide it.
  const undated = rows.filter((r) => !r._date).length;

  const archived = { failed: Math.max(0, Number(archivedCount) || 0) };

  return { totals, outcomes, archived, collections, collectionsTotal, perDay, attention, undated, timeZone: TZ, generatedAt: now.toISOString() };
}

module.exports = { buildDashboardStats, RANGES };
