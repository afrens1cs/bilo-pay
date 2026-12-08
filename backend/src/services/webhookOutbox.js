// Durable, retried delivery of payment notifications to a school's system
// (Acuemevo).
//
// The outbox entry is written in the same database transaction that records
// the payment (see markInvoicePaid), so a crash or a failed request can never
// lose a notification. We try to send immediately after the payment commits;
// failures are retried by the 5-minute cron with backoff for about two days,
// then marked `failed` (logged as an error → Sentry, and flagged by the daily
// reconciliation). `npm run webhooks:retry` re-queues failed entries.
//
// The entry's id is the delivery id sent as X-BiloHub-Delivery, identical on
// every attempt, so the receiver can drop duplicates.
//
//   webhook_outbox (id, provider, business_id, event, payload, status:
//     pending|delivered|failed|skipped, attempts, next_attempt_at, leased_until,
//     last_status, last_error, created_at, updated_at, delivered_at)

const db = require('../config/db');
const { isProduction } = require('../config/env');

const OUTBOX = 'webhook_outbox';
// Wait before retry n (minutes). 10 retries + the first try ≈ 52 hours.
const RETRY_MINUTES = [1, 5, 15, 30, 60, 120, 240, 480, 720, 1440];
const LEASE_MS = 2 * 60 * 1000;   // a claimed entry is ours for 2 min (request timeout is 15 s)

function outboxId(invoiceId, paymentDocId) {
  return `inv_${invoiceId}_${paymentDocId}`.slice(0, 400);
}

// Inserts an entry; call with the transaction client `c` that records the payment.
async function enqueue(c, id, { businessId, event, payload }) {
  await c.insert(OUTBOX, {
    id, provider: 'acuemevo', businessId, event, payload: db.json(payload),
    status: 'pending', attempts: 0, nextAttemptAt: db.NOW,
  }, { onConflict: 'do nothing', returning: null });
}

// Atomically takes a due entry for sending. Returns it, or null if it isn't
// due, isn't pending, or someone else holds the lease.
async function claim(id, now) {
  return db.one(
    `update ${OUTBOX} set leased_until = now() + ($3 || ' milliseconds')::interval
     where id = $1 and status = 'pending' and next_attempt_at <= $2
       and (leased_until is null or leased_until <= now())
     returning *`, [id, new Date(now), String(LEASE_MS)]);
}

// One delivery attempt. Returns 'delivered' | 'pending' | 'failed' | 'skipped',
// or null if the entry wasn't due / was taken by another worker.
async function attemptDelivery(id, { now = Date.now(), deliverFn } = {}) {
  const send = deliverFn || require('./acuemevo').deliver;
  const item = await claim(id, now);
  if (!item) return null;

  const label = `${item.event} for ${item.payload?.invoiceNumber || id}`;
  let r;
  try {
    r = await send(item.businessId, item.event, item.payload, { deliveryId: id });
  } catch (e) {
    r = { ok: false, error: e.message };
  }
  const attempts = (item.attempts || 0) + 1;
  const set = (fields) => db.update(OUTBOX, { id }, { attempts, leasedUntil: null, ...fields }, { returning: null });

  if (r.skipped) {
    // No callback URL configured for this business: nothing to deliver to.
    if (!isProduction()) await require('./acuemevo').deliverLegacy(item.payload);
    await set({ status: 'skipped', lastError: r.error || null });
    return 'skipped';
  }

  if (r.ok) {
    await set({ status: 'delivered', lastStatus: r.status ?? null, lastError: null, deliveredAt: db.NOW });
    console.log(`[Webhooks] ${label} delivered (HTTP ${r.status}, attempt ${attempts})`);
    return 'delivered';
  }

  const why = r.status ? `HTTP ${r.status}` : (r.error || 'unknown error');
  const giveUp = attempts > RETRY_MINUTES.length;
  await set({
    status: giveUp ? 'failed' : 'pending',
    lastStatus: r.status ?? null,
    lastError: why,
    nextAttemptAt: giveUp ? db.NOW : new Date(Date.now() + RETRY_MINUTES[attempts - 1] * 60000),
  });
  if (giveUp) {
    console.error(`[Webhooks] Gave up on ${label} after ${attempts} attempts: ${why} (business ${item.businessId})`);
    return 'failed';
  }
  console.warn(`[Webhooks] ${label} failed (${why}), attempt ${attempts}; retrying in ${RETRY_MINUTES[attempts - 1]} min`);
  return 'pending';
}

// Fire-and-forget first attempt right after the payment commits.
function kick(id) {
  attemptDelivery(id).catch((e) => console.error(`[Webhooks] Immediate attempt for ${id} errored: ${e.message}`));
}

let running = false;

// Cron: deliver everything due. Sequential to keep load on the receiver low.
async function processWebhookOutbox({ now = Date.now(), deliverFn } = {}) {
  if (running) return { attempted: 0 };
  running = true;
  try {
    const due = await db.query(
      `select id from ${OUTBOX} where status = 'pending' and next_attempt_at <= $1
       order by next_attempt_at limit 200`, [new Date(now)]);
    for (const d of due) await attemptDelivery(d.id, { now, deliverFn });
    return { attempted: due.length };
  } finally {
    running = false;
  }
}

// Puts failed entries back in the queue (all, one business, or one id).
async function requeueFailed({ id = null, businessId = null } = {}) {
  const rows = await db.query(
    `update ${OUTBOX} set status = 'pending', attempts = 0, next_attempt_at = now()
     where status = 'failed' and ($1::text is null or id = $1) and ($2::text is null or business_id = $2)
     returning id`, [id, businessId]);
  return rows.map((r) => r.id);
}

// Notices that failed or are still being retried, newest first (dashboard).
async function listUndelivered(businessId, { limit = 50 } = {}) {
  return db.query(
    `select * from ${OUTBOX}
     where business_id = $1 and (status = 'failed' or (status = 'pending' and attempts >= 1))
     order by created_at desc limit $2`, [businessId, limit]);
}

// Merchant "Resend now": re-queue one notice for this business and try it.
// Returns the attempt's outcome, 'busy' if it's being sent, or null if not found.
async function resendNow(id, businessId, { deliverFn } = {}) {
  const row = await db.one(
    `update ${OUTBOX} set status = 'pending', next_attempt_at = now(),
       attempts = case when status = 'failed' then 0 else attempts end
     where id = $1 and business_id = $2 and status in ('pending', 'failed')
       and (leased_until is null or leased_until <= now())
     returning id`, [id, businessId]);
  if (!row) {
    const exists = await db.one(`select status from ${OUTBOX} where id = $1 and business_id = $2`, [id, businessId]);
    return exists && ['pending', 'failed'].includes(exists.status) ? 'busy' : null;
  }
  return (await attemptDelivery(id, { deliverFn })) || 'busy';
}

module.exports = {
  OUTBOX, RETRY_MINUTES, outboxId, enqueue,
  attemptDelivery, kick, processWebhookOutbox, requeueFailed,
  listUndelivered, resendNow,
};
