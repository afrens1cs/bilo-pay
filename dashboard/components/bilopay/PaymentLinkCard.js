'use client';
import { useEffect, useRef, useState } from 'react';
import { CheckIcon, CopyIcon } from './Icons';

export default function PaymentLinkCard({ url, onCopied }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);

  // Same copy logic as before: Clipboard API, falling back to execCommand.
  async function copy() {
    let ok = false;
    if (navigator.clipboard?.writeText) { try { await navigator.clipboard.writeText(url); ok = true; } catch {} }
    if (!ok) { const ta = document.createElement('textarea'); ta.value = url; ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0'; document.body.appendChild(ta); ta.focus(); ta.select(); try { ok = document.execCommand('copy'); } catch {} document.body.removeChild(ta); }
    if (ok) {
      onCopied?.();
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 2000);
    }
  }

  return (
    <section className="rounded-[24px] bg-card border border-line p-7 flex-[3_1_360px] min-w-0">
      <h2 className="font-display font-extrabold text-2xl text-ink">Your payment link</h2>
      <p className="mt-1 text-[15px] text-muted">Share it anywhere. Customers pay with M-Pesa.</p>
      <div className="mt-5 flex flex-col sm:flex-row gap-3">
        <label htmlFor="payment-link" className="sr-only">Payment link</label>
        <input id="payment-link" readOnly value={url} onFocus={(e) => e.target.select()}
          className="flex-1 min-w-0 min-h-11 px-4 rounded-[16px] bg-tint border-[1.5px] border-field font-mono text-sm text-ink text-ellipsis overflow-hidden whitespace-nowrap outline-none focus:border-forest focus:outline-[3px] focus:outline-lime" />
        <button type="button" onClick={copy} aria-live="polite"
          className="min-h-11 px-6 rounded-[14px] bg-forest text-lime font-bold inline-flex items-center justify-center gap-2 hover:bg-forest-2 transition-colors shrink-0">
          {copied ? <CheckIcon className="w-4 h-4" /> : <CopyIcon className="w-4 h-4" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
    </section>
  );
}
