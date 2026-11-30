// Reminder opt-outs. Emails carry a signed "Stop reminders" link; the token
// names the business, the customer and the channel, and is HMAC-signed so it
// can't be forged or edited. Opt-outs stop REMINDERS only — invoices and
// receipts the customer asked for still arrive.

const crypto = require('crypto');
const { FieldValue } = require('firebase-admin/firestore');
const { db } = require('../config/firebase');
const { hashId } = require('../lib/secretBox');
const { normalizeKePhone } = require('../lib/phone');
const { customerRef } = require('./customers');

const CHANNELS = ['email', 'sms'];

const b64u = (s) => Buffer.from(s).toString('base64url');
const sign = (payload) => hashId(payload, 'unsubscribe');

function makeToken({ businessId, customerId, channel = 'email' }) {
  const payload = b64u(JSON.stringify({ b: businessId, c: customerId, ch: channel }));
  return `${payload}.${sign(payload)}`;
}

// Returns { businessId, customerId, channel } or null.
function readToken(token) {
  const [payload, sig] = String(token || '').split('.');
  if (!payload || !sig || payload.length > 400) return null;
  const want = sign(payload);
  if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
  try {
    const { b, c, ch } = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (typeof b !== 'string' || typeof c !== 'string' || !CHANNELS.includes(ch)) return null;
    return { businessId: b, customerId: c, channel: ch };
  } catch { return null; }
}

// Account-wide SMS opt-out (our one sender ID), keyed by a hash of the number.
const smsOptOutRef = (phone) => db.collection('sms_optouts')
  .doc(crypto.createHash('sha256').update(String(normalizeKePhone(phone) || phone)).digest('hex').slice(0, 32));

// Sets a customer's reminder preference for a channel.
async function setOptOut({ businessId, customerId, channel, optedOut, source }) {
  if (!CHANNELS.includes(channel)) throw new Error('Unknown channel');
  const field = channel === 'email' ? 'emailOptOut' : 'smsOptOut';
  await customerRef(businessId, customerId).set({
    [field]: !!optedOut,
    [`${field}At`]: optedOut ? FieldValue.serverTimestamp() : null,
    [`${field}Source`]: optedOut ? source : null,
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });
}

// True if this customer has turned off reminders on this channel.
function isOptedOut(customer, channel) {
  if (!customer) return false;
  return channel === 'email' ? !!customer.emailOptOut : !!customer.smsOptOut;
}

module.exports = { makeToken, readToken, setOptOut, isOptedOut, smsOptOutRef, CHANNELS };
