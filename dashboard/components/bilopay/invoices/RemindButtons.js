'use client';
import { useState } from 'react';
import { apiFetch } from '@/lib/api';
import { SmsIcon, MailIcon } from '../Icons';

// "Remind by SMS" / "Email" for an unpaid invoice. The backend sends at most
// one manual reminder per channel per day and respects opt-outs.
export default function RemindButtons({ user, invoice, showToast, size = 'md' }) {
  const [busy, setBusy] = useState(null);
  const btn = `inline-flex min-h-11 items-center justify-center gap-1.5 rounded-[12px] border border-line px-3 text-sm font-bold text-ink transition-colors
    hover:border-forest hover:text-forest disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-lime
    ${size === 'lg' ? 'flex-1 py-3' : ''}`;

  async function remind(channel) {
    if (busy) return;
    setBusy(channel);
    try {
      const r = await apiFetch(user, `/api/invoices/${encodeURIComponent(invoice.id)}/remind`, { method: 'POST', body: { channel } });
      showToast(r.message || 'Reminder sent');
    } catch (e) {
      showToast(e.message || 'Couldn’t send the reminder', 'error');
    } finally { setBusy(null); }
  }

  const label = invoice.invoiceNumber || 'this invoice';
  return (
    <div className="flex gap-2">
      <button type="button" className={btn} disabled={!invoice.parentPhone || !!busy} onClick={() => remind('sms')}
        aria-label={`Remind by SMS about ${label}`} title={invoice.parentPhone ? undefined : 'No phone number on this invoice'}>
        <SmsIcon className="h-4 w-4" />{busy === 'sms' ? 'Sending…' : 'Remind by SMS'}
      </button>
      <button type="button" className={btn} disabled={!invoice.parentEmail || !!busy} onClick={() => remind('email')}
        aria-label={`Remind by email about ${label}`} title={invoice.parentEmail ? undefined : 'No email on this invoice'}>
        <MailIcon className="h-4 w-4" />{busy === 'email' ? 'Sending…' : 'Email'}
      </button>
    </div>
  );
}
