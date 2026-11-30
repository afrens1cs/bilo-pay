// Resolves STK pushes stuck in `pending` (lost or late Safaricom callback) by
// asking M-Pesa's STK status query, then recording success/failure through
// the same idempotent paths the callback uses.
//
// Schedule: a payment is first checked 2 minutes after it was sent, then at
// 3, 5, 10, 15 and 30 minutes. If it's still unresolved after the last check
// it becomes `timed_out` (a late success callback still wins: the money moved).
//
// Safe to run twice / on several instances: each payment is leased inside a
// Firestore transaction before it is queried, and every outcome is recorded
// idempotently. Runs every minute from server.js; `npm run reconcile:stk` runs once.

const { Timestamp, FieldValue } = require('firebase-admin/firestore');
const { stkQueryShortcode } = require('../lib/mpesaParties');
const { db } = require('../config/firebase');
const { querySTKStatus, getBusinessCredentials } = require('./daraja');
const { recordStkSuccess, recordStkFailure } = require('./mpesaPayments');
const { interpretQuery } = require('../lib/mpesaResultCodes');

const SCHEDULE_MIN = [2, 3, 5, 10, 15, 30]; // minutes after the push, one query each
const MAX_ATTEMPTS = SCHEDULE_MIN.length;
const LEASE_MS = 60 * 1000;
const BATCH = 100;
const LOOKBACK_HOURS = 48; // older pending rows are left to the daily report

const toMs = (v) => (v?.toMillis ? v.toMillis() : v instanceof Date ? v.getTime() : Number(v) || 0);

// When attempt `n` (0-based) is due for a payment created at `createdMs`.
function dueAt(createdMs, n) {
  return createdMs + SCHEDULE_MIN[Math.min(n, MAX_ATTEMPTS - 1)] * 60 * 1000;
}

// Pure decision used by the job and the tests.
function nextAction(tx, nowMs) {
  if (tx.status !== 'pending' || tx.source !== 'stk_push') return 'skip';
  const created = toMs(tx.createdAt);
  if (!created) return 'skip';
  const attempts = Number(tx.queryAttempts || 0);
  // Give the last check 5 minutes to be answered by a callback before giving up.
  if (attempts >= MAX_ATTEMPTS) return nowMs >= dueAt(created, MAX_ATTEMPTS - 1) + 5 * 60 * 1000 ? 'time_out' : 'wait';
  if (nowMs < dueAt(created, attempts)) return 'wait';
  if (toMs(tx.leaseUntil) > nowMs) return 'wait';
  return 'query';
}

// Claims one attempt on a payment. Returns the fresh data, or null if someone
// else holds it or it no longer needs checking.
async function lease(ref, nowMs) {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const data = snap.data();
    const action = nextAction(data, nowMs);
    if (action === 'query') {
      tx.update(ref, {
        leaseUntil: nowMs + LEASE_MS,
        queryAttempts: FieldValue.increment(1),
        lastQueriedAt: FieldValue.serverTimestamp(),
      });
      return { action, data };
    }
    if (action === 'time_out') return { action, data };
    return null;
  });
}

async function runStkReconciler({ now = new Date() } = {}) {
  const nowMs = now.getTime();
  const stats = { scanned: 0, queried: 0, success: 0, failed: 0, timedOut: 0, stillPending: 0, errors: 0 };
  const snap = await db.collectionGroup('transactions')
    .where('status', '==', 'pending')
    .where('createdAt', '>=', Timestamp.fromMillis(nowMs - LOOKBACK_HOURS * 3600 * 1000))
    .where('createdAt', '<=', Timestamp.fromMillis(nowMs - SCHEDULE_MIN[0] * 60 * 1000))
    .orderBy('createdAt', 'asc')
    .limit(BATCH)
    .get();

  const credsCache = new Map();
  const credsFor = async (businessId) => {
    if (!credsCache.has(businessId)) credsCache.set(businessId, await getBusinessCredentials(businessId));
    return credsCache.get(businessId);
  };

  for (const doc of snap.docs) {
    stats.scanned += 1;
    if (!['query', 'time_out'].includes(nextAction(doc.data(), nowMs))) continue;
    const businessId = doc.data().businessId || doc.ref.parent.parent.id;
    try {
      const claimed = await lease(doc.ref, nowMs);
      if (!claimed) continue;

      if (claimed.action === 'time_out') {
        if (await recordStkFailure({ ref: doc.ref, businessId, status: 'timed_out', source: 'reconciler', resultDesc: `No result after ${MAX_ATTEMPTS} status checks` })) {
          stats.timedOut += 1;
        }
        continue;
      }

      stats.queried += 1;
      const biz = await credsFor(businessId);
      let q;
      try {
        const raw = await querySTKStatus(doc.id, biz ? { shortcode: stkQueryShortcode(biz), passkey: biz.passkey } : {});
        q = interpretQuery(raw);
      } catch {
        q = { outcome: 'pending' }; // query unavailable / still processing: try again next slot
      }

      if (q.outcome === 'success') {
        const r = await recordStkSuccess({
          ref: doc.ref, businessId, txData: { ...claimed.data, checkoutRequestId: doc.id },
          receiptNumber: null, amount: claimed.data.amount, source: 'reconciler',
        });
        if (r.claimed) stats.success += 1;
      } else if (q.outcome === 'failed') {
        if (await recordStkFailure({ ref: doc.ref, businessId, resultCode: q.resultCode, resultDesc: q.resultDesc, source: 'reconciler' })) {
          stats.failed += 1;
        }
      } else {
        stats.stillPending += 1;
      }
    } catch (e) {
      stats.errors += 1;
      console.error(`[StkReconciler] ${doc.id}: ${e.message}`);
    }
  }

  if (stats.queried || stats.timedOut || stats.errors) {
    console.log(`[StkReconciler] ${JSON.stringify(stats)}`);
  }
  return stats;
}

module.exports = { runStkReconciler, nextAction, dueAt, SCHEDULE_MIN, MAX_ATTEMPTS };
