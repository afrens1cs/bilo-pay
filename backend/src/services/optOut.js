// Reminder opt-outs. Emails carry a signed "Stop reminders" link; the token
// names the business, the customer and the channel, and is HMAC-signed so it
// can't be forged or edited. Opt-outs stop REMINDERS only — invoices and
// receipts the customer asked for still arrive.

const crypto = require('crypto');
const db = require('../config/db');
const { hashId } = require('../lib/secretBox');
const { normalizeKePhone } = require('../lib/phone');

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
const smsOptOutId = (phone) => crypto.createHash('sha256').update(String(normalizeKePhone(phone) || phone)).digest('hex').slice(0, 32);

async function recordSmsOptOut(phone, { source, senderId = null }) {
  await db.insert('sms_optouts', { phoneHash: smsOptOutId(phone), source, senderId },
    { onConflict: 'phoneHash', returning: null });
}

async function isSmsOptedOut(phone) {
  return !!(await db.one('select 1 from sms_optouts where phone_hash = $1', [smsOptOutId(phone)]));
}

// Sets a customer's reminder preference for a channel.
async function setOptOut({ businessId, customerId, channel, optedOut, source }) {
  if (!CHANNELS.includes(channel)) throw new Error('Unknown channel');
  const field = channel === 'email' ? 'emailOptOut' : 'smsOptOut';
  // Upsert: a link can arrive before the customer's totals were ever computed.
  await db.insert('customers', {
    businessId, id: customerId,
    [field]: !!optedOut,
    [`${field}At`]: optedOut ? new Date() : null,
    [`${field}Source`]: optedOut ? source : null,
  }, { onConflict: ['businessId', 'id'], returning: null });
}

// True if this customer has turned off reminders on this channel.
function isOptedOut(customer, channel) {
  if (!customer) return false;
  return channel === 'email' ? !!customer.emailOptOut : !!customer.smsOptOut;
}

module.exports = { makeToken, readToken, setOptOut, isOptedOut, recordSmsOptOut, isSmsOptedOut, CHANNELS };
