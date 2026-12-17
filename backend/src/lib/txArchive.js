// Archiving failed payment attempts. Pure: shared by the archive service, the
// dashboard stats and Reports, and mirrored in dashboard/components/bilopay/format.js.
//
// Archiving only hides a failed or timed-out attempt from the active
// dashboard. It never changes the payment's status. A row counts as archived
// only while it is archived AND still failed/timed out: if M-Pesa later
// confirms it (late callback or status query), it is a success like any other
// and is shown and counted as one; `archivedAt` stays as history.

const ARCHIVABLE_STATUSES = ['failed', 'timed_out'];
const MAX_ARCHIVE_REASON = 200;

const isArchivable = (t) => ARCHIVABLE_STATUSES.includes(t?.status);
const isArchived = (t) => !!t?.archivedAt && isArchivable(t);

// SQL for "not archived" (alias-free, for `where` clauses on transactions).
const ACTIVE_SQL = `not (archived_at is not null and status in ('failed', 'timed_out'))`;
const ARCHIVED_SQL = `(archived_at is not null and status in ('failed', 'timed_out'))`;

// How the dashboard should treat a failure, by reason key (lib/mpesaResultCodes).
//   retry: 'yes'    the merchant may resend the prompt
//          'verify' check the real M-Pesa result first (the money may have moved)
//          'no'     resending can't help
//   flag:  'mpesa_settings' the merchant's M-Pesa settings need fixing
// Every failed or timed-out attempt may be archived.
const HANDLING = {
  cancelled:          { retry: 'yes' },
  wrong_pin:          { retry: 'yes' },
  insufficient_funds: { retry: 'yes' },
  no_response:        { retry: 'yes' },
  expired:            { retry: 'yes' },
  busy:               { retry: 'yes' },
  not_sent:           { retry: 'yes', suggestNewNumber: true }, // often a wrong or unregistered number
  limit:              { retry: 'no' },
  till_mismatch:      { retry: 'yes', flag: 'mpesa_settings' }, // works once the settings are fixed
  timed_out:          { retry: 'verify' },
  unknown:            { retry: 'yes' },
};

function handlingFor(t) {
  const key = t?.status === 'timed_out' ? 'timed_out' : (HANDLING[t?.failureReason] ? t.failureReason : 'unknown');
  return { reasonKey: key, archivable: isArchivable(t), ...HANDLING[key] };
}

// Optional free-text reason. Returns the cleaned reason (or null); throws on bad input.
function cleanArchiveReason(reason) {
  if (reason === undefined || reason === null) return null;
  if (typeof reason !== 'string') throw new TypeError('Reason must be text');
  const r = reason.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (r.length > MAX_ARCHIVE_REASON) throw new RangeError(`Keep the reason under ${MAX_ARCHIVE_REASON} characters`);
  return r || null;
}

module.exports = {
  ARCHIVABLE_STATUSES, MAX_ARCHIVE_REASON, ACTIVE_SQL, ARCHIVED_SQL, HANDLING,
  isArchivable, isArchived, handlingFor, cleanArchiveReason,
};
