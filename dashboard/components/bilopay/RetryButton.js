import { RetryIcon } from './Icons';

// Re-sends the M-Pesa prompt for a failed payment. 44px tall touch target.
export default function RetryButton({ onClick, busy = false, label = 'Retry', describedBy }) {
  return (
    <button type="button" onClick={onClick} disabled={busy} aria-describedby={describedBy}
      className="min-h-11 inline-flex items-center gap-1.5 px-4 rounded-[12px] border border-forest text-forest text-sm font-bold
        hover:bg-forest hover:text-lime disabled:opacity-60 disabled:cursor-wait transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-lime">
      <RetryIcon className={`w-4 h-4 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" />
      {busy ? 'Sending…' : label}
    </button>
  );
}

// "Checking with M-Pesa" — shown on pending payments; updates by itself.
export function CheckingBadge() {
  return (
    <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-pending-fg" role="status">
      <span className="w-3.5 h-3.5 rounded-full border-2 border-pending-fg border-t-transparent animate-spin motion-reduce:animate-none" aria-hidden="true" />
      Checking with M-Pesa
    </span>
  );
}
