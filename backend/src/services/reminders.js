// Payment reminders by email and SMS.
//
// Rules live on the business (users/{uid}.reminders):
//   { id, name, enabled, when: 'before' | 'on' | 'after', days, channels: { email, sms } }
// Rules saved before SMS existed have no `channels` and mean email only.
//
// Each send is recorded at invoices/{id}/reminders/{ruleId}_{channel} and that
// record is claimed in a transaction BEFORE sending, so the job can run twice
// (or on two servers) and still never sends the same reminder twice. A failed
// send is retried on later runs, at most MAX_ATTEMPTS times.

const { FieldValue } = require('firebase-admin/firestore');
const { db } = require('../config/firebase');
const { sendReminderEmail } = require('./email');
const { sendSms, SmsError } = require('./sms');
const { customerRef } = require('./customers');
const { makeToken, isOptedOut } = require('./optOut');
const { audit } = require('./audit');
const { nairobiYmd, toYmd, diffDays } = require('../lib/dates');
const { maskPhone } = require('../lib/phone');

const BASE_URL = () => process.env.APP_BASE_URL || 'http://localhost:3001';
const MAX_ATTEMPTS = 3;
const LEASE_MS = 5 * 60 * 1000;
const CHANNELS = ['email', 'sms'];

// The schedule we suggest to new businesses.
const RECOMMENDED_RULES = [
  { id: 'r_before3', name: '3 days before', enabled: true, when: 'before', days: 3, channels: { email: true, sms: false } },
  { id: 'r_due',     name: 'On the due date', enabled: true, when: 'on', days: 0, channels: { email: true, sms: true } },
  { id: 'r_after3',  name: '3 days late', enabled: true, when: 'after', days: 3, channels: { email: true, sms: true } },
  { id: 'r_after7',  name: '7 days late', enabled: true, when: 'after', days: 7, channels: { email: true, sms: true } },
];

// Pure: a saved rule in today's shape, or null if it can never fire.
function normalizeRule(r) {
  if (!r || typeof r !== 'object' || !r.enabled) return null;
  const when = ['before', 'on', 'after'].includes(r.when) ? r.when : null;
  if (!when) return null;
  const days = when === 'on' ? 0 : Math.trunc(Number(r.days));
  if (when !== 'on' && !(days >= 1 && days <= 90)) return null;
  const channels = r.channels && typeof r.channels === 'object'
    ? { email: !!r.channels.email, sms: !!r.channels.sms }
    : { email: true, sms: false }; // legacy rules were email-only
  if (!channels.email && !channels.sms) return null;
  const id = String(r.id || `${when}_${days}`).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || `${when}_${days}`;
  return { id, name: String(r.name || '').slice(0, 60), when, days, channels };
}

// Pure: days from due date at which the rule fires (negative = before).
const offsetOf = (rule) => (rule.when === 'before' ? -rule.days : rule.when === 'after' ? rule.days : 0);

// Pure: [{ rule, channel }] due today for this invoice.
function dueReminders(rules, invoice, today) {
  const due = toYmd(invoice.dueDate);
  if (!due) return [];
  if (!['sent', 'partial'].includes(invoice.status)) return [];
  if (Number(invoice.amountDue || 0) - Number(invoice.amountPaid || 0) <= 0) return [];
  const daysPastDue = diffDays(due, today);
  const out = [];
  for (const raw of rules || []) {
    const rule = normalizeRule(raw);
    if (!rule || offsetOf(rule) !== daysPastDue) continue;
    for (const channel of CHANNELS) {
      if (!rule.channels[channel]) continue;
      if (channel === 'email' && !invoice.parentEmail) continue;
      if (channel === 'sms' && !invoice.parentPhone) continue;
      out.push({ rule, channel });
    }
  }
  return out;
}

const shortLink = (invoiceId) => `${BASE_URL()}/i/${invoiceId}`;

function payUrl(businessId, invoice) {
  const params = new URLSearchParams({
    businessId, invoiceId: invoice.id, amount: invoice.amountDue, description: invoice.invoiceNumber, email: invoice.parentEmail || '',
  });
  if (invoice.parentPhone) params.set('phone', invoice.parentPhone);
  return `${BASE_URL()}/pay?${params.toString()}`;
}

const fmtKes = (n) => `KES ${Math.round(Number(n) || 0).toLocaleString('en-KE')}`;
const fmtDay = (ymd) => new Date(`${ymd}T09:00:00Z`).toLocaleDateString('en-KE', { day: 'numeric', month: 'short', timeZone: 'UTC' });

// Pure: the reminder SMS. Short enough for 2 parts with a normal name.
function reminderSmsText({ bizName, invoice, daysPastDue }) {
  const balance = Math.max(0, Number(invoice.amountDue || 0) - Number(invoice.amountPaid || 0));
  const due = toYmd(invoice.dueDate);
  const when = daysPastDue > 0 ? `was due ${fmtDay(due)}` : daysPastDue === 0 ? 'is due today' : `is due ${fmtDay(due)}`;
  return `${String(bizName || 'Your school').slice(0, 30)}: invoice ${invoice.invoiceNumber} for ${fmtKes(balance)} ${when}. Pay by M-Pesa: ${shortLink(invoice.id)}`;
}

const reminderRef = (invoiceId, key) => db.collection('invoices').doc(invoiceId).collection('reminders').doc(key);

// Claims a send slot. Returns true if this caller should send now.
async function claim(ref, base) {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const now = Date.now();
    if (snap.exists) {
      const r = snap.data();
      if (r.status === 'sent' || r.status === 'skipped') return false;
      if (r.status === 'sending' && (r.leaseUntil?.toMillis?.() || 0) > now) return false;
      if ((r.attempts || 0) >= MAX_ATTEMPTS) return false;
      tx.update(ref, { status: 'sending', attempts: FieldValue.increment(1), leaseUntil: new Date(now + LEASE_MS), updatedAt: FieldValue.serverTimestamp() });
      return true;
    }
    tx.create(ref, { ...base, status: 'sending', attempts: 1, leaseUntil: new Date(now + LEASE_MS), createdAt: FieldValue.serverTimestamp() });
    return true;
  });
}

// Sends one reminder on one channel, recording the outcome. Never throws.
// Returns 'sent' | 'skipped' | 'failed' | 'duplicate'.
async function deliver({ biz, invoice, channel, key, ruleId, ruleName, trigger, today, customer }) {
  const ref = reminderRef(invoice.id, key);
  const base = { channel, ruleId, ruleName: ruleName || null, trigger, day: today, businessId: biz.id };
  if (!(await claim(ref, base))) return 'duplicate';

  const finish = (status, extra = {}) => ref.update({ status, ...extra, leaseUntil: null, updatedAt: FieldValue.serverTimestamp() });

  if (isOptedOut(customer, channel)) {
    await finish('skipped', { reason: 'opted_out' });
    return 'skipped';
  }
  const due = toYmd(invoice.dueDate);
  const daysPastDue = due ? diffDays(due, today) : 0;
  try {
    if (channel === 'email') {
      const unsubscribeUrl = invoice.customerId
        ? `${BASE_URL()}/api/unsubscribe?t=${encodeURIComponent(makeToken({ businessId: biz.id, customerId: invoice.customerId, channel: 'email' }))}`
        : null;
      const r = await sendReminderEmail({
        biz, invoice, paymentUrl: payUrl(biz.id, invoice), reminder: { name: ruleName || 'Reminder' },
        diffDays: -daysPastDue, unsubscribeUrl,
      });
      if (r?.skipped) throw new Error('Email sending isn’t configured');
      await finish('sent', { sentAt: FieldValue.serverTimestamp(), to: invoice.parentEmail });
    } else {
      const r = await sendSms({
        businessId: biz.id, to: invoice.parentPhone, kind: 'reminder',
        message: reminderSmsText({ bizName: biz.name, invoice, daysPastDue }),
      });
      await finish('sent', { sentAt: FieldValue.serverTimestamp(), to: maskPhone(invoice.parentPhone), provider: r.provider, providerId: r.providerId || null });
    }
    return 'sent';
  } catch (e) {
    const code = e instanceof SmsError ? e.code : 'failed';
    // Permanent problems aren't retried.
    const permanent = ['invalid_phone', 'opted_out'].includes(code);
    await finish(permanent ? 'skipped' : 'failed', { reason: code, error: String(e.message).slice(0, 200) }).catch(() => {});
    console.error(`[Reminders] ${channel} for ${invoice.invoiceNumber} ${permanent ? 'skipped' : 'failed'}: ${e.message}`);
    return permanent ? 'skipped' : 'failed';
  }
}

async function loadCustomer(businessId, invoice) {
  if (!invoice.customerId) return null;
  const snap = await customerRef(businessId, invoice.customerId).get().catch(() => null);
  return snap?.exists ? snap.data() : null;
}

// Scheduled job. Safe to run any number of times a day.
async function runDailyReminders({ now = new Date() } = {}) {
  const today = nairobiYmd(now);
  const tally = { sent: 0, skipped: 0, failed: 0, duplicate: 0 };
  let bizSnap;
  try {
    bizSnap = await db.collection('users').where('isActive', '==', true).get();
  } catch (err) {
    console.error(`[Reminders] Failed to fetch businesses: ${err.message}`);
    return tally;
  }

  for (const bizDoc of bizSnap.docs) {
    const biz = { id: bizDoc.id, ...bizDoc.data() };
    const rules = (biz.reminders || []).map(normalizeRule).filter(Boolean);
    if (!rules.length) continue;

    let invSnap;
    try {
      invSnap = await db.collection('invoices')
        .where('businessId', '==', bizDoc.id)
        .where('status', 'in', ['sent', 'partial'])
        .get();
    } catch (err) {
      console.error(`[Reminders] Failed to fetch invoices for ${bizDoc.id}: ${err.message}`);
      continue;
    }

    for (const invDoc of invSnap.docs) {
      const invoice = { id: invDoc.id, ...invDoc.data() };
      const due = dueReminders(rules, invoice, today);
      if (!due.length) continue;
      const customer = await loadCustomer(biz.id, invoice);
      const legacySent = invoice.remindersSent || {};
      for (const { rule, channel } of due) {
        // Sent by the old email-only job before this one existed.
        if (channel === 'email' && legacySent[rule.id]) { tally.duplicate++; continue; }
        const outcome = await deliver({
          biz, invoice, channel, key: `${rule.id}_${channel}`, ruleId: rule.id, ruleName: rule.name,
          trigger: 'schedule', today, customer,
        });
        tally[outcome]++;
      }
    }
  }
  console.log(`[Reminders] ${today}: ${tally.sent} sent, ${tally.skipped} skipped, ${tally.failed} failed, ${tally.duplicate} already sent`);
  return tally;
}

class RemindError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// "Remind now" from the dashboard: once per channel per invoice per day.
async function remindNow({ businessId, invoiceId, channel, actor, req, now = new Date() }) {
  if (!CHANNELS.includes(channel)) throw new RemindError('Choose email or SMS');
  const snap = await db.collection('invoices').doc(invoiceId).get();
  if (!snap.exists || snap.data().businessId !== businessId) throw new RemindError('Invoice not found', 404);
  const invoice = { id: snap.id, ...snap.data() };
  if (!['sent', 'partial'].includes(invoice.status) || Number(invoice.amountDue || 0) - Number(invoice.amountPaid || 0) <= 0) {
    throw new RemindError('This invoice has nothing left to pay', 409);
  }
  if (channel === 'email' && !invoice.parentEmail) throw new RemindError('This invoice has no email address', 409);
  if (channel === 'sms' && !invoice.parentPhone) throw new RemindError('This invoice has no phone number', 409);

  const bizSnap = await db.collection('users').doc(businessId).get();
  const biz = { id: businessId, ...bizSnap.data() };
  const customer = await loadCustomer(businessId, invoice);
  if (isOptedOut(customer, channel)) {
    throw new RemindError(`This customer turned off ${channel === 'sms' ? 'SMS' : 'email'} reminders`, 409);
  }

  const today = nairobiYmd(now);
  const outcome = await deliver({
    biz, invoice, channel, key: `manual_${channel}_${today}`, ruleId: 'manual', ruleName: 'Manual reminder',
    trigger: 'manual', today, customer,
  });
  if (outcome === 'duplicate') throw new RemindError(`Already reminded by ${channel === 'sms' ? 'SMS' : 'email'} today`, 409);
  if (outcome !== 'sent') {
    const r = (await reminderRef(invoiceId, `manual_${channel}_${today}`).get()).data() || {};
    throw new RemindError(r.reason === 'quota' ? r.error : `Couldn’t send the reminder. ${r.reason === 'invalid_phone' ? 'Check the phone number.' : 'Try again later.'}`, r.reason === 'quota' ? 429 : 502);
  }
  await audit(businessId, 'invoice.reminded', { actor, req, target: { invoiceId, invoiceNumber: invoice.invoiceNumber }, meta: { channel } });
  return { channel, invoiceNumber: invoice.invoiceNumber };
}

module.exports = {
  runDailyReminders, remindNow, RemindError,
  normalizeRule, dueReminders, offsetOf, reminderSmsText, shortLink, payUrl,
  RECOMMENDED_RULES, MAX_ATTEMPTS,
};
