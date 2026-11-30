// Recurring invoices: a schedule (users/{uid}/recurring/{id}) that issues a
// copy of its invoice template every N days/weeks/months between a start and
// an optional end date.
//
// Safe to run twice: each run's invoice has a deterministic id (schedule +
// run date) and is written with create(), and the schedule only advances with
// a compare-and-set on nextRunDate. A crash between the two steps is repaired
// on the next run (the invoice exists, so it is not made again).

const crypto = require('crypto');
const { FieldValue } = require('firebase-admin/firestore');
const { db } = require('../config/firebase');
const { validateInvoiceDraft, sendChannels } = require('../lib/invoiceInput');
const { isYmd, nairobiYmd, addDays, nthRun } = require('../lib/dates');
const { createInvoice } = require('./invoices');
const { deliverInvoice } = require('./invoiceDelivery');
const { audit } = require('./audit');

const UNITS = { day: 365, week: 52, month: 12 }; // max `every` per unit
const MAX_CATCH_UP = 3;  // runs per schedule per job run
const BATCH = 200;

class RecurringError extends Error {
  constructor(message, status = 400, fieldErrors) { super(message); this.status = status; this.fieldErrors = fieldErrors; }
}

const colRef = (businessId) => db.collection('users').doc(businessId).collection('recurring');

// Pure: validates a schedule. `existing` = the stored schedule when editing
// (interval and start date can't change after creation).
function validateSchedule(input = {}, { today = nairobiYmd(), existing = null } = {}) {
  const errors = {};
  const draft = validateInvoiceDraft({ ...input.template, issueDate: null, dueDate: null }, { today });
  if (draft.errors) Object.assign(errors, draft.errors);

  const unit = existing ? existing.interval.unit : input.interval?.unit;
  const every = existing ? existing.interval.every : Math.trunc(Number(input.interval?.every ?? 1));
  if (!UNITS[unit]) errors.interval = 'Choose days, weeks or months';
  else if (!(every >= 1 && every <= UNITS[unit])) errors.interval = `Repeat every 1 to ${UNITS[unit]} ${unit}s`;

  const startDate = existing ? existing.startDate : String(input.startDate || '');
  if (!isYmd(startDate)) errors.startDate = 'Pick a start date';
  else if (!existing && startDate < today) errors.startDate = 'The start date can’t be in the past';

  const endDate = input.endDate ? String(input.endDate) : null;
  if (endDate && !isYmd(endDate)) errors.endDate = 'Pick a valid end date';
  else if (endDate && isYmd(startDate) && endDate < startDate) errors.endDate = 'The end date must be after the start date';

  const dueInDays = input.dueInDays == null || input.dueInDays === '' ? 7 : Math.trunc(Number(input.dueInDays));
  if (!(dueInDays >= 0 && dueInDays <= 90)) errors.dueInDays = 'Due 0 to 90 days after each invoice';

  if (Object.keys(errors).length) return { value: null, errors };
  const { issueDate, dueDate, ...template } = draft.value;
  return {
    errors: null,
    value: {
      name: String(input.name || template.reference || template.parentName).slice(0, 80),
      template,
      interval: { unit, every },
      startDate, endDate, dueInDays,
      send: { email: input.send?.email !== false, sms: input.send?.sms === true },
    },
  };
}

// Pure: first run date on/after `today`, and its index, for a schedule.
function nextOnOrAfter(s, today) {
  let n = s.runCount || 0;
  let d = nthRun(s.startDate, s.interval.unit, s.interval.every, n);
  while (d < today && n < 10000) { n++; d = nthRun(s.startDate, s.interval.unit, s.interval.every, n); }
  return { n, date: d };
}

const ended = (s, date) => !!s.endDate && date > s.endDate;

async function createSchedule({ businessId, input, actor, req }) {
  const { value, errors } = validateSchedule(input);
  if (errors) throw new RecurringError(Object.values(errors)[0], 400, errors);
  const ref = colRef(businessId).doc();
  const doc = {
    ...value, businessId, active: true, status: 'active', runCount: 0,
    nextRunDate: value.startDate, lastRunDate: null, lastInvoiceId: null,
    createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
  };
  await ref.create(doc);
  await audit(businessId, 'recurring.created', { actor, req, target: { recurringId: ref.id }, meta: { interval: value.interval, amount: value.template.amountDue } });
  return { id: ref.id, ...doc };
}

async function updateSchedule({ businessId, id, input, actor, req, today = nairobiYmd() }) {
  const ref = colRef(businessId).doc(id);
  const snap = await ref.get();
  if (!snap.exists) throw new RecurringError('Schedule not found', 404);
  const s = snap.data();
  const patch = { updatedAt: FieldValue.serverTimestamp() };

  if (input.template || input.endDate !== undefined || input.dueInDays !== undefined || input.send || input.name) {
    const { value, errors } = validateSchedule({
      name: input.name ?? s.name,
      template: input.template ?? { ...s.template, customerName: s.template.parentName, customerEmail: s.template.parentEmail, customerPhone: s.template.parentPhone },
      endDate: input.endDate !== undefined ? input.endDate : s.endDate,
      dueInDays: input.dueInDays ?? s.dueInDays,
      send: input.send ?? s.send,
    }, { today, existing: s });
    if (errors) throw new RecurringError(Object.values(errors)[0], 400, errors);
    Object.assign(patch, { name: value.name, template: value.template, endDate: value.endDate, dueInDays: value.dueInDays, send: value.send });
  }

  if (typeof input.active === 'boolean' && input.active !== s.active) {
    if (input.active) {
      // Resuming: skip the runs missed while paused instead of issuing them all now.
      const { n, date } = nextOnOrAfter(s, today);
      const endDate = patch.endDate !== undefined ? patch.endDate : s.endDate;
      if (endDate && date > endDate) throw new RecurringError('This schedule has already ended. Change the end date to resume it', 409);
      Object.assign(patch, { active: true, status: 'active', runCount: n, nextRunDate: date });
    } else {
      Object.assign(patch, { active: false, status: 'paused' });
    }
  }
  await ref.update(patch);
  await audit(businessId, 'recurring.updated', { actor, req, target: { recurringId: id }, meta: { fields: Object.keys(input || {}) } });
  return { id, ...s, ...patch };
}

async function deleteSchedule({ businessId, id, actor, req }) {
  const ref = colRef(businessId).doc(id);
  if (!(await ref.get()).exists) throw new RecurringError('Schedule not found', 404);
  await ref.delete(); // invoices already issued stay (they keep recurringId)
  await audit(businessId, 'recurring.deleted', { actor, req, target: { recurringId: id } });
}

const runInvoiceId = (businessId, scheduleId, runDate) =>
  `rec_${crypto.createHash('sha256').update(`${businessId}|${scheduleId}|${runDate}`).digest('hex').slice(0, 24)}`;

// Issues one due run of a schedule. Returns 'created' | 'exists' | 'skipped'.
async function runOnce(ref, s, biz) {
  const runDate = s.nextRunDate;
  const docId = runInvoiceId(s.businessId, ref.id, runDate);
  let invoice = null;
  let outcome = 'exists';
  if (!(await db.collection('invoices').doc(docId).get()).exists) {
    try {
      invoice = await createInvoice({
        businessId: s.businessId,
        payload: {
          ...s.template, issueDate: runDate, dueDate: addDays(runDate, s.dueInDays || 0),
          source: 'recurring', recurringId: ref.id, recurringRunDate: runDate, docId,
        },
      });
      outcome = 'created';
    } catch (e) {
      if (!(e.code === 6 || /ALREADY_EXISTS/.test(e.message))) throw e;
    }
  }

  // Advance only if nobody else did (compare-and-set on nextRunDate).
  const advanced = await db.runTransaction(async (tx) => {
    const cur = await tx.get(ref);
    if (!cur.exists || cur.data().nextRunDate !== runDate) return false;
    const c = cur.data();
    const n = (c.runCount || 0) + 1;
    const next = nthRun(c.startDate, c.interval.unit, c.interval.every, n);
    const done = ended(c, next);
    tx.update(ref, {
      runCount: n, nextRunDate: next, lastRunDate: runDate, lastInvoiceId: docId,
      ...(done ? { active: false, status: 'ended' } : {}),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return true;
  });

  if (invoice) {
    await deliverInvoice(biz, invoice, sendChannels(s.send, invoice))
      .catch((e) => console.error(`[Recurring] Delivery failed for ${invoice.invoiceNumber}: ${e.message}`));
  }
  return advanced || outcome === 'created' ? outcome : 'skipped';
}

// Scheduled job. Safe to run twice, on two servers, or after a crash.
async function runRecurring({ now = new Date() } = {}) {
  const today = nairobiYmd(now);
  const tally = { created: 0, exists: 0, skipped: 0, ended: 0, errors: 0 };
  const snap = await db.collectionGroup('recurring')
    .where('active', '==', true).where('nextRunDate', '<=', today)
    .limit(BATCH).get();
  const bizCache = new Map();

  for (const doc of snap.docs) {
    let s = doc.data();
    try {
      if (!bizCache.has(s.businessId)) {
        const b = await db.collection('users').doc(s.businessId).get();
        bizCache.set(s.businessId, b.exists ? { id: b.id, ...b.data() } : null);
      }
      const biz = bizCache.get(s.businessId);
      if (!biz?.isActive) { tally.skipped++; continue; }

      for (let i = 0; i < MAX_CATCH_UP && s.active && s.nextRunDate <= today; i++) {
        if (ended(s, s.nextRunDate)) {
          await doc.ref.update({ active: false, status: 'ended', updatedAt: FieldValue.serverTimestamp() });
          tally.ended++;
          break;
        }
        tally[await runOnce(doc.ref, s, biz)]++;
        s = (await doc.ref.get()).data();
        if (!s) break;
      }
    } catch (e) {
      tally.errors++;
      console.error(`[Recurring] Schedule ${doc.id} failed: ${e.message}`);
    }
  }
  if (snap.size) console.log(`[Recurring] ${today}: ${tally.created} created, ${tally.exists} already existed, ${tally.ended} ended, ${tally.errors} errors`);
  return tally;
}

module.exports = {
  validateSchedule, nextOnOrAfter, runInvoiceId,
  createSchedule, updateSchedule, deleteSchedule, runRecurring,
  RecurringError, colRef,
};
