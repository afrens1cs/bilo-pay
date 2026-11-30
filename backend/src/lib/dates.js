// Calendar dates as 'YYYY-MM-DD' strings in Kenya time. Invoices store due and
// issue dates this way, so reminders and recurring runs compare calendar days,
// not instants (the server runs in UTC; Nairobi is UTC+3 with no DST).

const TZ_OFFSET_MS = 3 * 60 * 60 * 1000; // Africa/Nairobi
const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;

function isYmd(s) {
  const m = YMD.exec(String(s || ''));
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

const fmt = (d) => d.toISOString().slice(0, 10);

// Today's date in Nairobi.
function nairobiYmd(now = new Date()) {
  return fmt(new Date(now.getTime() + TZ_OFFSET_MS));
}

// Accepts 'YYYY-MM-DD', an ISO string or a Date/Timestamp; returns 'YYYY-MM-DD' or null.
function toYmd(v) {
  if (!v) return null;
  if (typeof v === 'string' && isYmd(v.slice(0, 10)) && v.length <= 10) return v;
  const d = typeof v.toDate === 'function' ? v.toDate() : new Date(v);
  return Number.isNaN(d.getTime()) ? null : nairobiYmd(d);
}

function parse(ymd) {
  const m = YMD.exec(ymd);
  return Date.UTC(+m[1], +m[2] - 1, +m[3]);
}

function addDays(ymd, n) {
  return fmt(new Date(parse(ymd) + n * 86400000));
}

// Whole days from a to b (b - a).
function diffDays(a, b) {
  return Math.round((parse(b) - parse(a)) / 86400000);
}

// The n-th occurrence of a schedule anchored on `start` (n = 0 is `start`).
// Months keep the anchor's day, clamped to the month's end (Jan 31 -> Feb 28 -> Mar 31).
function nthRun(start, unit, every, n) {
  if (unit === 'day')  return addDays(start, every * n);
  if (unit === 'week') return addDays(start, 7 * every * n);
  if (unit === 'month') {
    const [y, m, d] = start.split('-').map(Number);
    const total = (m - 1) + every * n;
    const year = y + Math.floor(total / 12);
    const month = ((total % 12) + 12) % 12;
    const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    return fmt(new Date(Date.UTC(year, month, Math.min(d, last))));
  }
  throw new Error(`Unknown interval unit: ${unit}`);
}

module.exports = { isYmd, nairobiYmd, toYmd, addDays, diffDays, nthRun };
