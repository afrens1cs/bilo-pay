// Recurring invoices: a schedule (recurring_schedules row) that issues a
// copy of its invoice template every N days/weeks/months between a start and
// an optional end date.
//
// Safe to run twice: each run's invoice has a deterministic id (schedule +
// run date) and is written with create(), and the schedule only advances with
// a compare-and-set on nextRunDate. A crash between the two steps is repaired
// on the next run (the invoice exists, so it is not made again).

const crypto = require('crypto');
const db = require('../config/db');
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

// Row <-> schedule object (the API and the logic use interval/send objects).
function fromRow(r) {
  if (!r) return null;
  const { intervalUnit, intervalEvery, sendEmail, sendSms, ...rest } = r;
  return { ...rest, interval: { unit: intervalUnit, every: intervalEvery }, send: { email: sendEmail, sms: sendSms } };
}
function toRow(v) {
  const { interval, send, template, ...rest } = v;
  return {
    ...rest,
    ...(template ? { template: db.json(template) } : {}),
    ...(interval ? { intervalUnit: interval.unit, intervalEvery: interval.every } : {}),
    ...(send ? { sendEmail: send.email !== false, sendSms: send.sms === true } : {}),
  };
}
const getSchedule = async (businessId, id) =>
  fromRow(await db.one('select * from recurring_schedules where id = $1 and business_id = $2', [id, businessId]));
const listSchedules = async (businessId) =>
  (await db.query('select * from recurring_schedules where business_id = $1 order by created_at desc', [businessId])).map(fromRow);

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
  const doc = fromRow(await db.insert('recurring_schedules', toRow({
    ...value, businessId, active: true, status: 'active', runCount: 0,
    nextRunDate: value.startDate, lastRunDate: null, lastInvoiceId: null,
  })));
  await audit(businessId, 'recurring.created', { actor, req, target: { recurringId: doc.id }, meta: { interval: value.interval, amount: value.template.amountDue } });
  return doc;
}

async function updateSchedule({ businessId, id, input, actor, req, today = nairobiYmd() }) {
  const s = await getSchedule(businessId, id);
  if (!s) throw new RecurringError('Schedule not found', 404);
  const patch = {};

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
  const updated = Object.keys(patch).length
    ? fromRow(await db.update('recurring_schedules', { id, businessId }, toRow(patch)))
    : s;
  await audit(businessId, 'recurring.updated', { actor, req, target: { recurringId: id }, meta: { fields: Object.keys(input || {}) } });
  return updated;
}

async function deleteSchedule({ businessId, id, actor, req }) {
  // Invoices already issued stay (their recurring_id is set to null by the FK).
  if (!(await db.remove('recurring_schedules', { id, businessId }))) throw new RecurringError('Schedule not found', 404);
  await audit(businessId, 'recurring.deleted', { actor, req, target: { recurringId: id } });
}

const runInvoiceId = (businessId, scheduleId, runDate) =>
  `rec_${crypto.createHash('sha256').update(`${businessId}|${scheduleId}|${runDate}`).digest('hex').slice(0, 24)}`;

// Issues one due run of a schedule. Returns 'created' | 'exists' | 'skipped'.
async function runOnce(s, biz) {
  const runDate = s.nextRunDate;
  const docId = runInvoiceId(s.businessId, s.id, runDate);
  let invoice = null;
  let outcome = 'exists';
  if (!(await db.one('select 1 from invoices where id = $1', [docId]))) {
    try {
      invoice = await createInvoice({
        businessId: s.businessId,
        payload: {
          ...s.template, issueDate: runDate, dueDate: addDays(runDate, s.dueInDays || 0),
          source: 'recurring', recurringId: s.id, recurringRunDate: runDate, docId,
        },
      });
      outcome = 'created';
    } catch (e) {
      if (e.code !== '23505') throw e; // unique violation: another run made it
    }
  }

  // Advance only if nobody else did (compare-and-set on next_run_date).
  const advanced = await db.tx(async (c) => {
    const cur = fromRow(await c.one('select * from recurring_schedules where id = $1 for update', [s.id]));
    if (!cur || cur.nextRunDate !== runDate) return false;
    const n = (cur.runCount || 0) + 1;
    const next = nthRun(cur.startDate, cur.interval.unit, cur.interval.every, n);
    const done = ended(cur, next);
    await c.update('recurring_schedules', { id: s.id }, {
      runCount: n, nextRunDate: next, lastRunDate: runDate, lastInvoiceId: docId,
      ...(done ? { active: false, status: 'ended' } : {}),
    }, { returning: null });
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
  const due = (await db.query(
    'select * from recurring_schedules where active and next_run_date <= $1 order by next_run_date limit $2',
    [today, BATCH])).map(fromRow);
  const bizCache = new Map();

  for (let s of due) {
    const id = s.id;
    try {
      if (!bizCache.has(s.businessId)) {
        bizCache.set(s.businessId, await db.one('select * from businesses where id = $1', [s.businessId]));
      }
      const biz = bizCache.get(s.businessId);
      if (!biz?.isActive) { tally.skipped++; continue; }

      for (let i = 0; i < MAX_CATCH_UP && s.active && s.nextRunDate <= today; i++) {
        if (ended(s, s.nextRunDate)) {
          await db.update('recurring_schedules', { id }, { active: false, status: 'ended' }, { returning: null });
          tally.ended++;
          break;
        }
        tally[await runOnce(s, biz)]++;
        s = fromRow(await db.one('select * from recurring_schedules where id = $1', [id]));
        if (!s) break;
      }
    } catch (e) {
      tally.errors++;
      console.error(`[Recurring] Schedule ${id} failed: ${e.message}`);
    }
  }
  if (due.length) console.log(`[Recurring] ${today}: ${tally.created} created, ${tally.exists} already existed, ${tally.ended} ended, ${tally.errors} errors`);
  return tally;
}

module.exports = {
  validateSchedule, nextOnOrAfter, runInvoiceId,
  createSchedule, updateSchedule, deleteSchedule, runRecurring,
  getSchedule, listSchedules, RecurringError,
};
