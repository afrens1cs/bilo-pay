// SMS through one BiloPay Africa's Talking account (env), behind a tiny
// adapter so the provider can change in one file. SMS_PROVIDER=log (the
// default when no key is set) only logs a masked line — nothing is sent.
// Each business has a monthly cap so one school can't run up the bill.

const axios = require('axios');
const { FieldValue } = require('firebase-admin/firestore');
const { db } = require('../config/firebase');
const { normalizeKePhone, maskPhone } = require('../lib/phone');
const { nairobiYmd } = require('../lib/dates');

const MONTHLY_CAP = () => Math.max(0, parseInt(process.env.SMS_MONTHLY_CAP_PER_BUSINESS || '500', 10) || 0);

function provider() {
  const p = (process.env.SMS_PROVIDER || '').toLowerCase();
  if (p) return p;
  return process.env.AT_API_KEY && process.env.AT_USERNAME ? 'africastalking' : 'log';
}

class SmsError extends Error {
  constructor(message, code = 'failed') { super(message); this.code = code; }
}

// Plain GSM-7 friendly text, trimmed to 3 SMS parts.
function smsText(s) {
  return String(s).replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 459);
}

async function sendViaAfricasTalking(to, message) {
  const sandbox = process.env.AT_USERNAME === 'sandbox';
  const url = sandbox
    ? 'https://api.sandbox.africastalking.com/version1/messaging'
    : 'https://api.africastalking.com/version1/messaging';
  const form = new URLSearchParams({ username: process.env.AT_USERNAME, to: `+${to}`, message });
  if (process.env.AT_SENDER_ID) form.set('from', process.env.AT_SENDER_ID);
  const res = await axios.post(url, form.toString(), {
    headers: { apiKey: process.env.AT_API_KEY, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    timeout: 15000,
  });
  const r = res.data?.SMSMessageData?.Recipients?.[0];
  // 100 Processed, 101 Sent, 102 Queued — anything else is a failure.
  if (!r || ![100, 101, 102].includes(Number(r.statusCode))) {
    throw new SmsError(`Africa's Talking refused the message (${r?.status || 'no recipient'})`, r?.status === 'UserInBlacklist' ? 'opted_out' : 'failed');
  }
  return { providerId: r.messageId || null, cost: r.cost || null };
}

// Reserves one SMS from the business's monthly allowance (transaction).
async function reserveQuota(businessId) {
  const cap = MONTHLY_CAP();
  const month = nairobiYmd().slice(0, 7);
  const ref = db.collection('sms_usage').doc(`${businessId}_${month}`);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const used = snap.exists ? snap.data().count || 0 : 0;
    if (cap && used >= cap) return false;
    tx.set(ref, { businessId, month, count: FieldValue.increment(1), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    return true;
  });
}

async function isGloballyOptedOut(phone) {
  const { smsOptOutRef } = require('./optOut');
  return (await smsOptOutRef(phone).get()).exists;
}

// Sends one SMS for a business. Throws SmsError (code: invalid_phone,
// opted_out, quota, failed). Returns { provider, providerId }.
async function sendSms({ businessId, to, message, kind = 'sms' }) {
  const phone = normalizeKePhone(to);
  if (!phone) throw new SmsError('That isn’t a valid Kenyan mobile number', 'invalid_phone');
  if (await isGloballyOptedOut(phone)) throw new SmsError('This number has opted out of SMS', 'opted_out');
  if (!(await reserveQuota(businessId))) {
    throw new SmsError(`This month’s SMS limit (${MONTHLY_CAP()}) is used up`, 'quota');
  }
  const text = smsText(message);
  const p = provider();
  if (p === 'log') {
    console.log(`[SMS:log] ${kind} → ${maskPhone(phone)} (${text.length} chars) — not sent, no provider configured`);
    return { provider: 'log', providerId: null };
  }
  if (p !== 'africastalking') throw new SmsError(`Unknown SMS_PROVIDER "${p}"`);
  try {
    const r = await sendViaAfricasTalking(phone, text);
    console.log(`[SMS] ${kind} → ${maskPhone(phone)} sent`);
    return { provider: p, ...r };
  } catch (e) {
    if (e instanceof SmsError) throw e;
    // Axios errors can include the request (with the API key header): log the message only.
    throw new SmsError(`SMS provider error: ${e.response?.status || e.code || 'network'}`);
  }
}

module.exports = { sendSms, smsText, SmsError, provider, MONTHLY_CAP };
