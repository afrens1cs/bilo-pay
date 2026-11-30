'use client';
import { useSyncExternalStore } from 'react';

export const COLORS = {
  forest: '#0D2B22',
  lime: '#C8F169',
  grid: '#E3DECF',
  muted: '#5B6B63',
  sand: '#DDD7C6',
  success: '#0D2B22',
  pending: '#E8A820',
  failed: '#D9553F',
};

export const OUTCOMES = [
  { key: 'success', label: 'Success', color: COLORS.success },
  { key: 'pending', label: 'Pending', color: COLORS.pending },
  { key: 'failed',  label: 'Failed',  color: COLORS.failed },
];

export const AXIS_TICK = { fill: COLORS.muted, fontSize: 12, fontFamily: 'var(--font-dm-sans)' };

const TZ = 'Africa/Nairobi';
// Server sends Nairobi calendar days as YYYY-MM-DD.
const asDate = (day) => new Date(`${day}T12:00:00+03:00`);
export const fmtDay   = (day) => asDate(day).toLocaleDateString('en-KE', { day: 'numeric', month: 'short', timeZone: TZ });
export const fmtWeekday = (day) => asDate(day).toLocaleDateString('en-KE', { weekday: 'short', timeZone: TZ });
export const fmtLongDay = (day) => asDate(day).toLocaleDateString('en-KE', { weekday: 'long', day: 'numeric', month: 'long', timeZone: TZ });
export const compact = (n) => new Intl.NumberFormat('en-KE', { notation: 'compact', maximumFractionDigits: 1 }).format(n);

function subscribe(cb) {
  const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
  mq.addEventListener('change', cb);
  return () => mq.removeEventListener('change', cb);
}
export function useReducedMotion() {
  return useSyncExternalStore(subscribe,
    () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    () => true);
}

export function ChartCard({ title, subtitle, action, children, labelledBy }) {
  return (
    <section aria-labelledby={labelledBy} className="rounded-[24px] bg-card border border-line p-7 min-w-0">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-[200px]">
          <h2 id={labelledBy} className="font-display font-extrabold text-xl leading-tight text-ink">{title}</h2>
          {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
        </div>
        {action}
      </header>
      <div className="mt-5">{children}</div>
    </section>
  );
}

// Friendly empty state with a flat placeholder instead of empty axes.
export function EmptyChart({ message = 'Your first payments will appear here', height = 180 }) {
  return (
    <div className="relative rounded-[18px] bg-tint border border-rule flex flex-col items-center justify-center text-center px-6" style={{ height }}>
      <svg aria-hidden="true" viewBox="0 0 200 40" className="absolute inset-x-6 bottom-8 h-10 w-[calc(100%-48px)]" preserveAspectRatio="none">
        <line x1="0" y1="30" x2="200" y2="30" stroke={COLORS.sand} strokeWidth="3" strokeLinecap="round" strokeDasharray="2 8" />
      </svg>
      <p className="relative font-bold text-ink">{message}</p>
      <p className="relative mt-1 text-sm text-muted">Charts fill in as customers pay.</p>
    </div>
  );
}

// Forest tooltip with lime text.
export function TooltipBox({ title, rows }) {
  return (
    <div className="rounded-[12px] bg-forest px-3 py-2 shadow-lg">
      <p className="text-xs font-bold text-white/80">{title}</p>
      {rows.map(([k, v]) => (
        <p key={k} className="text-sm font-bold text-lime whitespace-nowrap">{k ? `${k}: ` : ''}{v}</p>
      ))}
    </div>
  );
}
