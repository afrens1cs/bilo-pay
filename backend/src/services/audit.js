// Audit log: who did what, per business, in users/{uid}/audit (backend-only
// writes; the school can read its own log). Payment events written elsewhere
// use the same collection and the same `event` field.
//
//   await audit(businessId, 'invoice.created', { actor: actorFrom(req), target: { invoiceId } });
//
// Never put full phone numbers, credentials or tokens in `meta`.

const { FieldValue } = require('firebase-admin/firestore');
const { db } = require('../config/firebase');
const { hashId } = require('../lib/secretBox');
const { getClientIP } = require('../middleware/mpesaSecurity');

// Keys that must never reach the log, even by accident.
const FORBIDDEN = /passkey|password|secret|token|apikey|phone(?!Masked|Last4)/i;

function scrub(obj) {
  if (!obj || typeof obj !== 'object') return obj ?? null;
  const out = Array.isArray(obj) ? [] : {};
  for (const [k, v] of Object.entries(obj)) {
    if (FORBIDDEN.test(k)) continue;
    out[k] = v && typeof v === 'object' && !(v instanceof Date) ? scrub(v) : v;
  }
  return out;
}

function actorFrom(req) {
  if (req?.user?.uid) return { type: 'user', uid: req.user.uid, email: req.user.email || null };
  if (req?.integration) return { type: 'integration', provider: req.integration.provider };
  return { type: 'system' };
}

// Best-effort: an audit write failing must never fail the action itself.
async function audit(businessId, action, { actor = { type: 'system' }, target = null, meta = null, req = null } = {}) {
  if (!businessId) return;
  try {
    await db.collection('users').doc(businessId).collection('audit').add({
      event: action,
      action,
      businessId,
      actor: scrub(actor),
      target: scrub(target),
      meta: scrub(meta),
      ipHash: req ? hashId(getClientIP(req), 'ip') : null,
      timestamp: FieldValue.serverTimestamp(),
    });
  } catch (e) {
    console.error(`[Audit] Failed to record ${action} for ${businessId}: ${e.message}`);
  }
}

module.exports = { audit, actorFrom, scrub };
