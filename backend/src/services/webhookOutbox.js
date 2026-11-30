// Durable, retried delivery of payment notifications to a school's system
// (Acuemevo).
//
// The outbox entry is written in the same Firestore transaction that records
// the payment (see markInvoicePaid), so a crash or a failed request can never
// lose a notification. We try to send immediately after the payment commits;
// failures are retried by the 5-minute cron with backoff for about two days,
// then marked `failed` (logged as an error → Sentry, and flagged by the daily
// reconciliation). `npm run webhooks:retry` re-queues failed entries.
//
// The entry's id is the delivery id sent as X-BiloHub-Delivery, identical on
// every attempt, so the receiver can drop duplicates.
//
//   webhook_outbox/{id}  { provider, businessId, event, payload, status:
//     pending|delivered|failed|skipped, attempts, nextAttemptAt (ms), leasedUntil (ms),
//     lastStatus, lastError, createdAt, updatedAt, deliveredAt }

const { db } = require('../config/firebase');
const { FieldValue } = require('firebase-admin/firestore');
const { isProduction } = require('../config/env');

const OUTBOX = 'webhook_outbox';
// Wait before retry n (minutes). 10 retries + the first try ≈ 52 hours.
const RETRY_MINUTES = [1, 5, 15, 30, 60, 120, 240, 480, 720, 1440];
const LEASE_MS = 2 * 60 * 1000;   // a claimed entry is ours for 2 min (request timeout is 15 s)

const outboxRef = (id) => db.collection(OUTBOX).doc(id);

function outboxId(invoiceId, paymentDocId) {
  return `inv_${invoiceId}_${paymentDocId}`.slice(0, 400);
}

function newEntry({ businessId, event, payload }) {
  return {
    provider: 'acuemevo',
    businessId,
    event,
    payload,
    status: 'pending',
    attempts: 0,
    nextAttemptAt: 0,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  };
}

// Takes a short lease so the immediate attempt and the cron (or two server
// instances) never send the same entry at the same time.
async function claim(ref, now) {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const item = snap.data();
    if (item.status !== 'pending' || (item.nextAttemptAt || 0) > now) return null;
    if ((item.leasedUntil || 0) > Date.now()) return null;      // someone is sending it
    tx.update(ref, { leasedUntil: Date.now() + LEASE_MS });
    return item;
  });
}

// One delivery attempt. Returns the new status, or null if the entry was not
// due / already taken. Never throws for delivery failures.
async function attemptDelivery(id, { now = Date.now(), deliverFn } = {}) {
  const send = deliverFn || require('./acuemevo').deliver;
  const ref = outboxRef(id);
  const item = await claim(ref, now);
  if (!item) return null;

  const label = `${item.event} for ${item.payload?.invoiceNumber || id}`;
  let r;
  try {
    r = await send(item.businessId, item.event, item.payload, { deliveryId: id });
  } catch (e) {
    r = { ok: false, error: e.message };
  }
  const attempts = (item.attempts || 0) + 1;

  if (r.skipped) {
    // School has no callback URL saved. Dev/demo falls back to the env-var URL.
    if (!isProduction()) await require('./acuemevo').deliverLegacy(item.payload);
    await ref.update({ status: 'skipped', attempts, leasedUntil: 0, lastError: r.error || null, updatedAt: FieldValue.serverTimestamp() });
    return 'skipped';
  }

  if (r.ok) {
    await ref.update({
      status: 'delivered', attempts, leasedUntil: 0, lastStatus: r.status ?? null, lastError: null,
      deliveredAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
    });
    console.log(`[Webhooks] ${label} delivered (HTTP ${r.status}, attempt ${attempts})`);
    return 'delivered';
  }

  const why = r.status ? `HTTP ${r.status}` : (r.error || 'unknown error');
  const giveUp = attempts > RETRY_MINUTES.length;
  await ref.update({
    status: giveUp ? 'failed' : 'pending',
    attempts,
    leasedUntil: 0,
    lastStatus: r.status ?? null,
    lastError: why,
    nextAttemptAt: giveUp ? 0 : Date.now() + RETRY_MINUTES[attempts - 1] * 60000,
    updatedAt: FieldValue.serverTimestamp(),
  });
  if (giveUp) {
    console.error(`[Webhooks] Gave up on ${label} after ${attempts} attempts: ${why} (business ${item.businessId})`);
    return 'failed';
  }
  console.warn(`[Webhooks] ${label} failed (${why}), attempt ${attempts}; retrying in ${RETRY_MINUTES[attempts - 1]} min`);
  return 'pending';
}

// Fire-and-forget first attempt, right after the payment transaction commits.
function kick(id) {
  attemptDelivery(id).catch((e) => console.error(`[Webhooks] Immediate attempt for ${id} errored: ${e.message}`));
}

let running = false;

// Cron: retry everything that is due.
async function processWebhookOutbox({ now = Date.now(), deliverFn } = {}) {
  if (running) return { attempted: 0 };
  running = true;
  try {
    // Small queue: filter due entries in memory (avoids a composite index).
    const snap = await db.collection(OUTBOX).where('status', '==', 'pending').limit(200).get();
    const due = snap.docs.filter((d) => (d.data().nextAttemptAt || 0) <= now);
    for (const d of due) await attemptDelivery(d.id, { now, deliverFn });
    return { attempted: due.length };
  } finally {
    running = false;
  }
}

// Manual re-queue of failed entries (one id, or all of a business's).
async function requeueFailed({ id = null, businessId = null } = {}) {
  let docs;
  if (id) {
    const s = await outboxRef(id).get();
    docs = s.exists && s.data().status === 'failed' ? [s] : [];
  } else {
    let q = db.collection(OUTBOX).where('status', '==', 'failed');
    if (businessId) q = q.where('businessId', '==', businessId);
    docs = (await q.get()).docs;
  }
  for (const d of docs) {
    await d.ref.update({ status: 'pending', attempts: 0, nextAttemptAt: 0, updatedAt: FieldValue.serverTimestamp() });
  }
  return docs.map((d) => d.id);
}

// Dashboard: this school's notifications that haven't gone through yet
// (gave up, or failed at least once and waiting to retry). Newest first.
async function listUndelivered(businessId, { limit = 50 } = {}) {
  const snap = await db.collection(OUTBOX)
    .where('businessId', '==', businessId)
    .where('status', 'in', ['pending', 'failed'])
    .limit(200).get();
  return snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((w) => w.status === 'failed' || (w.attempts || 0) >= 1)
    .sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0))
    .slice(0, limit);
}

// Dashboard "Resend": make one entry due now and try it straight away.
// Only the owning school can do this. Returns the attempt's resulting status,
// 'busy' if another attempt holds it right now, or null if not resendable.
async function resendNow(id, businessId, { deliverFn } = {}) {
  const ref = outboxRef(id);
  const ok = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return false;
    const w = snap.data();
    if (w.businessId !== businessId || !['pending', 'failed'].includes(w.status)) return false;
    if ((w.leasedUntil || 0) > Date.now()) return 'busy';      // being sent right now
    tx.update(ref, {
      status: 'pending', nextAttemptAt: 0,
      ...(w.status === 'failed' ? { attempts: 0 } : {}),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return true;
  });
  if (ok !== true) return ok === 'busy' ? 'busy' : null;
  return (await attemptDelivery(id, { deliverFn })) || 'busy';
}

module.exports = {
  OUTBOX, RETRY_MINUTES, outboxRef, outboxId, newEntry,
  attemptDelivery, kick, processWebhookOutbox, requeueFailed,
  listUndelivered, resendNow,
};
