'use client';
import { useEffect, useId, useRef, useState } from 'react';

// "More actions" menu for one payment (Retry, Archive, View details…).
// The list is fixed-positioned under its button so a scrolling table can't clip
// it. Keyboard: Enter/Space/↓ opens, ↑/↓/Home/End move, Esc closes and returns
// focus to the button, Tab closes. 44px targets.
// items: [{ key, label, onSelect, tone?: 'danger', hint? }]
export default function TxActionMenu({ items, label = 'More actions' }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);
  const btnRef = useRef(null);
  const listRef = useRef(null);
  const menuId = useId();
  const visible = (items || []).filter(Boolean);

  function place() {
    const r = btnRef.current?.getBoundingClientRect();
    if (!r) return;
    const height = 52 * visible.length + 12;
    const below = r.bottom + 6 + height <= window.innerHeight;
    setPos({ right: Math.max(8, window.innerWidth - r.right), ...(below ? { top: r.bottom + 6 } : { bottom: window.innerHeight - r.top + 6 }) });
  }

  function openMenu(focusLast = false) {
    place();
    setOpen(true);
    requestAnimationFrame(() => {
      const els = listRef.current?.querySelectorAll('[role="menuitem"]');
      els?.[focusLast ? els.length - 1 : 0]?.focus();
    });
  }
  function close(returnFocus = true) {
    setOpen(false);
    if (returnFocus) btnRef.current?.focus();
  }

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (!listRef.current?.contains(e.target) && !btnRef.current?.contains(e.target)) setOpen(false);
    };
    const onMove = () => setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    window.addEventListener('resize', onMove);
    window.addEventListener('scroll', onMove, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
      window.removeEventListener('resize', onMove);
      window.removeEventListener('scroll', onMove, true);
    };
  }, [open]);

  function onListKey(e) {
    const els = [...(listRef.current?.querySelectorAll('[role="menuitem"]') || [])];
    const i = els.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'Tab') setOpen(false);
    else if (e.key === 'ArrowDown') { e.preventDefault(); els[(i + 1) % els.length]?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); els[(i - 1 + els.length) % els.length]?.focus(); }
    else if (e.key === 'Home') { e.preventDefault(); els[0]?.focus(); }
    else if (e.key === 'End') { e.preventDefault(); els[els.length - 1]?.focus(); }
  }

  if (!visible.length) return null;
  return (
    <>
      <button ref={btnRef} type="button" aria-label={label} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
        onClick={() => (open ? close(false) : openMenu())}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); openMenu(); }
          if (e.key === 'ArrowUp') { e.preventDefault(); openMenu(true); }
        }}
        className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-[12px] border border-line text-ink
          hover:border-forest hover:bg-cream transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-lime">
        <svg viewBox="0 0 24 24" className="w-5 h-5" fill="currentColor" aria-hidden="true" focusable="false">
          <circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" />
        </svg>
      </button>
      {open && pos && (
        <div ref={listRef} id={menuId} role="menu" aria-label={label} onKeyDown={onListKey}
          style={{ position: 'fixed', ...pos }}
          className="z-40 w-64 max-w-[calc(100vw-16px)] rounded-[20px] border border-line bg-card py-1.5 shadow-lg">
          {visible.map((it) => (
            <button key={it.key} type="button" role="menuitem" tabIndex={-1}
              onClick={() => { setOpen(false); it.onSelect(); }}
              className={`w-full min-h-11 px-4 py-2.5 text-left text-sm font-semibold transition-colors hover:bg-tint focus:bg-tint focus:outline-none
                ${it.tone === 'danger' ? 'text-failed-fg' : 'text-ink'}`}>
              {it.label}
              {it.hint && <span className="block text-xs font-normal text-muted mt-0.5">{it.hint}</span>}
            </button>
          ))}
        </div>
      )}
    </>
  );
}
