'use client';
// Shared bits for the Overview analytics. Money arrives from the server in
// integer cents; it is only formatted here, never calculated.

export const RANGES = [
  { key: '7d', label: '7D', name: 'Last 7 days' },
  { key: '30d', label: '30D', name: 'Last 30 days' },
  { key: '90d', label: '90D', name: 'Last 90 days' },
  { key: '1y', label: '1Y', name: 'Last 12 months' },
];

// "KES 12,500" (or "KES 12,500.50" when there are cents); negatives as "−KES 1,000".
export function fmtCents(cents, { sign = false } = {}) {
  const n = Number(cents) || 0;
  const abs = Math.abs(n);
  const whole = Math.floor(abs / 100).toLocaleString('en-KE');
  const frac = abs % 100;
  const s = `KES ${whole}${frac ? `.${String(frac).padStart(2, '0')}` : ''}`;
  if (n < 0) return `−${s}`;
  return sign && n > 0 ? `+${s}` : s;
}

// Axis ticks: "12.5K" from cents.
export const compactCents = (cents) =>
  new Intl.NumberFormat('en-KE', { notation: 'compact', maximumFractionDigits: 1 }).format((Number(cents) || 0) / 100);

export function RangeTabs({ value, onChange, label = 'Date range' }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-[14px] bg-card border border-line p-1">
      {RANGES.map((r) => (
        <button key={r.key} type="button" role="radio" aria-checked={value === r.key} title={r.name}
          onClick={() => onChange(r.key)}
          className={`min-h-10 min-w-12 px-3 rounded-[10px] text-sm font-bold transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-lime ${
            value === r.key ? 'bg-forest text-lime' : 'text-ink hover:bg-tint'}`}>
          {r.label}<span className="sr-only">: {r.name}</span>
        </button>
      ))}
    </div>
  );
}

// Two-option toggle (e.g. Month / Year).
export function Toggle({ options, value, onChange, label }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-[12px] bg-tint border border-rule p-1">
      {options.map((o) => (
        <button key={o.key} type="button" role="radio" aria-checked={value === o.key} onClick={() => onChange(o.key)}
          className={`min-h-9 px-3 rounded-[9px] text-sm font-bold transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-lime ${
            value === o.key ? 'bg-forest text-lime' : 'text-ink hover:bg-card'}`}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

// "Not enough data" panel used instead of a number or a chart.
export function Unavailable({ title = 'Not enough data yet', reason, height = 160 }) {
  return (
    <div className="rounded-[18px] bg-tint border border-rule flex flex-col items-center justify-center text-center px-6 py-6" style={{ minHeight: height }}>
      <p className="font-bold text-ink">{title}</p>
      {reason && <p className="mt-1 max-w-[46ch] text-sm text-muted">{reason}</p>}
    </div>
  );
}

// Small caption under a chart/card title saying exactly which dates it covers.
export const RangeCaption = ({ children }) => (
  <span className="inline-flex items-center rounded-full bg-tint border border-rule px-2.5 py-0.5 text-xs font-bold text-muted">{children}</span>
);
