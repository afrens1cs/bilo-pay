'use client';
import { useEffect, useRef } from 'react';
import { XIcon } from './Icons';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// Accessible dialog shell: role="dialog" + aria-modal, labelled by its title.
// Focus moves inside on open (first field, or [data-autofocus]), Tab is trapped,
// Esc closes (unless `busy`), page scroll is locked, and focus returns to the
// opener on close. Bottom sheet on phones, centred card from sm.
// `alert` is pinned above the footer (outside the scroll area) so a submit error
// is always visible next to the button that caused it.
export default function Modal({ titleId, eyebrow, title, subtitle, onClose, busy = false, children, alert, footer }) {
  const panelRef = useRef(null);
  const latest = useRef({ onClose, busy });
  useEffect(() => { latest.current = { onClose, busy }; });

  useEffect(() => {
    const panel = panelRef.current;
    const opener = document.activeElement;
    const first = panel.querySelector('[data-autofocus]') || panel.querySelector('input, select, textarea');
    (first || panel).focus();

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    function onKey(e) {
      if (e.key === 'Escape' && !latest.current.busy) { e.stopPropagation(); latest.current.onClose(); return; }
      if (e.key !== 'Tab') return;
      const items = [...panel.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null);
      if (!items.length) return;
      const firstEl = items[0], lastEl = items[items.length - 1];
      if (e.shiftKey && document.activeElement === firstEl) { e.preventDefault(); lastEl.focus(); }
      else if (!e.shiftKey && document.activeElement === lastEl) { e.preventDefault(); firstEl.focus(); }
    }
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
      if (opener && typeof opener.focus === 'function' && document.contains(opener)) opener.focus();
    };
  }, []);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-forest/55 backdrop-blur-[2px] sm:items-center sm:p-4">
      <div ref={panelRef} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="flex max-h-[92vh] w-full flex-col overflow-hidden rounded-t-[28px] border border-line bg-card shadow-2xl outline-none sm:max-w-[580px] sm:rounded-[28px]">
        <header className="flex items-start justify-between gap-4 border-b border-rule px-6 pb-5 pt-6 sm:px-8">
          <div className="min-w-0">
            {eyebrow && <p className="text-xs font-bold uppercase tracking-[0.12em] text-muted">{eyebrow}</p>}
            <h2 id={titleId} className="mt-1 font-display text-[26px] font-extrabold leading-tight tracking-[-0.01em] text-ink">{title}</h2>
            {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
          </div>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Close"
            className="-mr-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-[12px] text-muted transition-colors hover:bg-cream hover:text-ink disabled:opacity-40">
            <XIcon className="h-5 w-5" />
          </button>
        </header>
        <div className="flex-1 overflow-y-auto px-6 py-6 sm:px-8">{children}</div>
        {(alert || footer) && (
          <footer className="border-t border-rule bg-tint px-6 py-4 sm:px-8">
            {alert && <div className="mb-3">{alert}</div>}
            {footer && <div className="flex flex-col-reverse gap-3 sm:flex-row">{footer}</div>}
          </footer>
        )}
      </div>
    </div>
  );
}

// Shared form styling for dashboard forms (modals and inline panels).
export const ui = {
  label:   'mb-2 block text-sm font-bold text-ink',
  input:   'h-12 w-full rounded-[14px] border-[1.5px] border-field bg-card px-4 text-[15px] text-ink placeholder:text-muted/80 transition-colors focus:border-forest focus:outline focus:outline-[3px] focus:outline-lime',
  section: 'text-xs font-bold uppercase tracking-[0.12em] text-muted',
  addBtn:  '-mr-2 inline-flex min-h-11 items-center gap-1 rounded-[12px] px-3 text-sm font-bold text-forest transition-colors hover:bg-cream',
  iconBtn: 'flex h-12 w-12 shrink-0 items-center justify-center rounded-[14px] text-muted transition-colors hover:bg-failed-bg/60 hover:text-failed-fg',
  primary: 'inline-flex h-12 flex-1 items-center justify-center gap-2 rounded-[14px] bg-forest px-5 text-[15px] font-bold text-lime transition-colors hover:bg-forest-2 disabled:cursor-progress',
  secondary: 'inline-flex h-12 flex-1 items-center justify-center rounded-[14px] border-[1.5px] border-field bg-card px-5 text-[15px] font-bold text-ink transition-colors hover:border-forest disabled:opacity-50',
  danger:  'inline-flex h-12 flex-1 items-center justify-center gap-2 rounded-[14px] bg-failed-fg px-5 text-[15px] font-bold text-white transition-colors hover:bg-[#7E1609] disabled:cursor-progress',
};

export function Spinner() {
  return <span aria-hidden="true" className="h-4 w-4 rounded-full border-2 border-current border-t-transparent animate-spin motion-reduce:animate-none" />;
}
