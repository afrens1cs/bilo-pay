// Archive / restore failed payment attempts, and list the archived ones.
//
// Archiving hides a failed or timed-out attempt from the active dashboard. It
// writes only archived_at / archived_by / archive_reason: the payment's status,
// M-Pesa ids, result code, failure reason and receipt are never touched, and
// nothing is deleted. Restoring clears those three columns again; the full
// history (who, when, why) stays in audit_log. Every query is scoped to the
// signed-in business, so another business's payment reads as "not found".

const db = require('../config/db');
const { audit } = require('./audit');
const { isArchivable, isArchived, cleanArchiveReason, handlingFor, ARCHIVED_SQL } = require('../lib/txArchive');
const { maskPhone } = require('../lib/phone');

class ArchiveError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const LIST_MAX = 100;

// Who did it, for archived_by (no secrets; email may be null).
const actorLabel = (actor) => String(actor?.email || actor?.uid || actor?.type || 'unknown').slice(0, 200);

async function archivePayment({ businessId, id, reason, actor, req }) {
  let cleanReason;
  try { cleanReason = cleanArchiveReason(reason); } catch (e) { throw new ArchiveError(e.message, 400); }

  const result = await db.tx(async (c) => {
    const t = await c.one('select * from transactions where id = $1 and business_id = $2 for update', [id, businessId]);
    if (!t) throw new ArchiveError('Payment not found', 404);
    if (!isArchivable(t)) {
      throw new ArchiveError(t.status === 'pending'
        ? 'This payment is still being checked with M-Pesa, so it can’t be archived yet'
        : 'Only failed payments can be archived', 409);
    }
    if (isArchived(t)) return { row: t, already: true };
    const row = await c.update('transactions', { id, businessId }, {
      archivedAt: db.NOW, archivedBy: actorLabel(actor), archiveReason: cleanReason,
    });
    return { row, already: false };
  });

  if (!result.already) {
    await audit(businessId, 'payment.archived', {
      actor, req,
      target: { checkoutRequestId: id },
      meta: { status: result.row.status, failureReason: result.row.failureReason || null, reason: cleanReason },
    });
  }
  return { payment: toArchivedView(result.row), alreadyArchived: result.already };
}

async function restorePayment({ businessId, id, actor, req }) {
  const result = await db.tx(async (c) => {
    const t = await c.one('select * from transactions where id = $1 and business_id = $2 for update', [id, businessId]);
    if (!t) throw new ArchiveError('Payment not found', 404);
    if (!t.archivedAt) throw new ArchiveError('This payment isn’t archived', 409);
    const row = await c.update('transactions', { id, businessId }, { archivedAt: null, archivedBy: null, archiveReason: null });
    return { row, before: t };
  });

  // The archive details leave the row, so keep them in the audit trail.
  await audit(businessId, 'payment.restored', {
    actor, req,
    target: { checkoutRequestId: id },
    meta: {
      status: result.row.status,
      archivedAt: result.before.archivedAt, archivedBy: result.before.archivedBy, archiveReason: result.before.archiveReason,
    },
  });
  return { payment: toArchivedView(result.row) };
}

// What the dashboard may see of an archived attempt (no encrypted phone, no
// provider payloads). The phone is stored masked; only the last 4 digits go out.
function toArchivedView(t) {
  const h = handlingFor(t);
  return {
    id: t.id,
    status: t.status,
    source: t.source,
    amount: Math.round(Number(t.amount || 0)),
    phone: t.phone ? maskPhone(String(t.phone)) : null,
    receiptNumber: t.receiptNumber || null,
    accountRef: t.accountRef || null,
    studentName: t.studentName || null,
    invoiceId: t.invoiceId || null,
    failureReason: h.reasonKey,
    failureLabel: t.failureLabel || null,
    resultCode: t.resultCode ?? null,
    resultDesc: t.resultDesc || null,
    attempt: t.attempt || 1,
    retryOf: t.retryOf || null,
    latestRetryId: t.latestRetryId || null,
    createdAt: t.createdAt || null,
    failedAt: t.failedAt || null,
    archivedAt: t.archivedAt || null,
    archivedBy: t.archivedBy || null,
    archiveReason: t.archiveReason || null,
  };
}

// Pure: validated list options.
function parseListQuery({ q, reason, limit, offset } = {}) {
  const out = { q: null, reason: null, limit: 25, offset: 0 };
  if (q != null && q !== '') {
    if (typeof q !== 'string' || q.length > 60) throw new ArchiveError('Search for 60 characters or fewer');
    out.q = q.trim() || null;
  }
  if (reason != null && reason !== '' && reason !== 'all') {
    if (typeof reason !== 'string' || !/^[a-z_]{2,30}$/.test(reason)) throw new ArchiveError('Unknown failure reason');
    out.reason = reason;
  }
  if (limit != null && limit !== '') {
    const n = Number(limit);
    if (!Number.isInteger(n) || n < 1 || n > LIST_MAX) throw new ArchiveError(`Limit must be 1 to ${LIST_MAX}`);
    out.limit = n;
  }
  if (offset != null && offset !== '') {
    const n = Number(offset);
    if (!Number.isInteger(n) || n < 0 || n > 100000) throw new ArchiveError('Invalid offset');
    out.offset = n;
  }
  return out;
}

const likeEscape = (s) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

// One business's archived failures, newest archive first, with search
// (receipt, M-Pesa request id, account reference, phone's last digits,
// exact amount) and a failure-reason filter.
async function listArchived(businessId, query) {
  const { q, reason, limit, offset } = parseListQuery(query);
  const where = ['business_id = $1', ARCHIVED_SQL];
  const params = [businessId];
  if (reason === 'timed_out') where.push(`status = 'timed_out'`);
  else if (reason === 'unknown') where.push(`status = 'failed' and (failure_reason is null or failure_reason = 'unknown')`);
  else if (reason) { params.push(reason); where.push(`status = 'failed' and failure_reason = $${params.length}`); }
  if (q) {
    params.push(`%${likeEscape(q)}%`);
    const p = `$${params.length}`;
    const ors = [`receipt_number ilike ${p}`, `id ilike ${p}`, `account_ref ilike ${p}`, `failure_label ilike ${p}`];
    const digits = q.replace(/\D/g, '');
    if (digits.length >= 3 && digits.length === q.replace(/\s/g, '').length) {
      params.push(`%${digits.slice(-4)}`);
      ors.push(`phone like $${params.length}`);
    }
    if (/^\d+(\.\d{1,2})?$/.test(q)) {
      params.push(Number(q));
      ors.push(`amount = $${params.length}`);
    }
    where.push(`(${ors.join(' or ')})`);
  }
  const sqlWhere = where.join(' and ');
  const [rows, count] = await Promise.all([
    db.query(`select * from transactions where ${sqlWhere} order by archived_at desc, created_at desc limit $${params.length + 1} offset $${params.length + 2}`,
      [...params, limit, offset]),
    db.one(`select count(*)::int as n from transactions where ${sqlWhere}`, params),
  ]);
  return { payments: rows.map(toArchivedView), total: count?.n || 0, limit, offset };
}

// Archived failures for a business (dashboard analytics).
async function countArchived(businessId) {
  const r = await db.one(`select count(*)::int as n from transactions where business_id = $1 and ${ARCHIVED_SQL}`, [businessId]);
  return r?.n || 0;
}

module.exports = { archivePayment, restorePayment, listArchived, countArchived, parseListQuery, toArchivedView, ArchiveError, LIST_MAX };
