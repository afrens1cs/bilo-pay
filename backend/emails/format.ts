// Formatting helpers shared by every email. All money goes through formatMoney,
// all dates through formatDate / formatDateTime (East Africa Time).

const TZ = 'Africa/Nairobi';

export function formatNumber(amount: number | string | null | undefined): string {
  const n = Number(amount);
  return (Number.isFinite(n) ? n : 0).toLocaleString('en-KE', { maximumFractionDigits: 2 });
}

// "KES 24,700"; negatives (discounts, credits) as "−KES 1,000".
export function formatMoney(amount: number | string | null | undefined, currency = 'KES'): string {
  const n = Number(amount);
  const sign = Number.isFinite(n) && n < 0 ? '−' : '';
  return `${sign}${currency} ${formatNumber(Math.abs(Number.isFinite(n) ? n : 0))}`;
}

function toDate(d: Date | string | number | null | undefined): Date | null {
  if (d === null || d === undefined || d === '') return null;
  const date = d instanceof Date ? d : new Date(d);
  return Number.isNaN(date.getTime()) ? null : date;
}

// "27 November 2026"
export function formatDate(d: Date | string | number | null | undefined, month: 'long' | 'short' = 'long'): string {
  const date = toDate(d);
  return date ? date.toLocaleDateString('en-GB', { day: 'numeric', month, year: 'numeric', timeZone: TZ }) : '';
}

// "27 November 2026 at 23:17"
export function formatDateTime(d: Date | string | number | null | undefined): string {
  const date = toDate(d);
  if (!date) return '';
  const time = date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: TZ });
  return `${formatDate(date)} at ${time}`;
}

// Calendar-day comparison in Nairobi: true when the due date is before today.
export function isPastDue(due: Date | string | number | null | undefined, now: Date = new Date()): boolean {
  const date = toDate(due);
  if (!date) return false;
  const day = (x: Date) => x.toLocaleDateString('en-CA', { timeZone: TZ }); // YYYY-MM-DD
  return day(date) < day(now);
}

// Treat blank, "null", "undefined" (any case) as missing, so we never print "KRA PIN: Null".
export function cleanText(v: unknown): string {
  if (v === null || v === undefined) return '';
  const s = String(v).trim();
  return /^(null|undefined|none|n\/a)$/i.test(s) ? '' : s;
}

// "Marist Lane, Karen · +254 700 000 000" from whatever parts exist.
export function joinParts(parts: unknown[], sep = ' · '): string {
  return parts.map(cleanText).filter(Boolean).join(sep);
}

// Absolute URL for a hosted asset. The base comes from config (APP_BASE_URL),
// never hardcoded; refuses to build a localhost/dev URL in production.
export function assetUrl(base: string | undefined, path: string): string {
  const b = cleanText(base).replace(/\/+$/, '');
  if (!b) return '';
  const prod = process.env.NODE_ENV === 'production' || process.env.APP_ENV === 'production';
  if (prod && /localhost|127\.0\.0\.1|example\.com/i.test(b)) return '';
  return `${b}/${path.replace(/^\/+/, '')}`;
}
