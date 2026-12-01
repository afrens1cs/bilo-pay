// Audit log: who did what, per business, in the audit_log table (backend-only
// writes; the school can read its own rows). Payment events written elsewhere
// use the same collection and the same `event` field.
//
//   await audit(businessId, 'invoice.created', { actor: actorFrom(req), target: { invoiceId } });
//
// Never put full phone numbers, credentials or tokens in `meta`.

const db = require('../config/db');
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
    await db.insert('audit_log', {
      businessId,
      event: action,
      actor: db.json(scrub(actor)),
      target: db.json(scrub(target)),
      meta: db.json(scrub(meta)),
      ipHash: req ? hashId(getClientIP(req), 'ip') : null,
    }, { returning: null });
  } catch (e) {
    console.error(`[Audit] Failed to record ${action} for ${businessId}: ${e.message}`);
  }
}

// Payment events (STK, C2B, card): the event-specific fields go in `details`.
// `details.phone` must already be masked. Best-effort like audit().
async function auditEvent(businessId, event, details = {}, { success = null } = {}) {
  try {
    await db.insert('audit_log', { businessId: businessId || null, event, success, details: db.json(details) }, { returning: null });
  } catch (e) {
    console.error(`[Audit] Failed to record ${event} for ${businessId}: ${e.message}`);
  }
}

module.exports = { audit, auditEvent, actorFrom, scrub };
