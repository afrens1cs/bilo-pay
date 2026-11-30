'use client';
import { useEffect, useState } from 'react';
import { collection, query, where, limit, onSnapshot } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import RemindButtons from './RemindButtons';
import { AlertIcon, CheckIcon, RepeatIcon, UploadIcon } from '../Icons';
import { kes, balanceOf, isOverdue, todayYmd, fmtDate } from '../format';

// Overview card: overdue invoices with reminder buttons, plus shortcuts to the
// recurring and bulk (CSV) invoice tools.
export default function InvoicesRemindersCard({ user, showToast, onOpen }) {
  const [invoices, setInvoices] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!user) return undefined;
    const q = query(collection(db, 'invoices'), where('businessId', '==', user.uid), limit(200));
    return onSnapshot(q, (snap) => { setInvoices(snap.docs.map((d) => ({ id: d.id, ...d.data() }))); setError(null); },
      () => setError('Couldn’t load invoices'));
  }, [user]);

  const today = todayYmd();
  const overdue = (invoices || []).filter((i) => isOverdue(i, today))
    .sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)));
  const overdueTotal = overdue.reduce((s, i) => s + balanceOf(i), 0);

  return (
    <section aria-labelledby="inv-rem-title" className="rounded-[24px] border border-line bg-card">
      <header className="flex flex-wrap items-baseline justify-between gap-3 px-6 pt-5">
        <h2 id="inv-rem-title" className="font-display text-2xl font-extrabold text-ink">Invoices and reminders</h2>
        {overdue.length > 0 && (
          <span className="inline-flex items-center gap-1.5 text-sm font-bold text-failed-fg">
            <AlertIcon className="h-4 w-4" />{overdue.length} overdue · {kes(overdueTotal)}
          </span>
        )}
      </header>

      <div className="px-6 py-4">
        {error ? (
          <p role="alert" className="rounded-[14px] bg-failed-bg/60 px-4 py-3 text-sm text-failed-fg">{error}. Refresh the page to try again.</p>
        ) : invoices === null ? (
          <p className="py-6 text-center text-sm text-muted" role="status">Loading invoices…</p>
        ) : overdue.length === 0 ? (
          <p className="flex items-center gap-2 rounded-[14px] bg-success-bg/50 px-4 py-3 text-sm font-semibold text-success-fg">
            <CheckIcon className="h-4 w-4" />No overdue invoices. Reminders go out automatically on your schedule.
          </p>
        ) : (
          <ul className="divide-y divide-rule">
            {overdue.slice(0, 5).map((inv) => (
              <li key={inv.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="truncate font-semibold text-ink">{inv.parentName}</p>
                  <p className="text-sm text-muted">
                    <span className="font-mono">{inv.invoiceNumber}</span> · {kes(balanceOf(inv))} ·{' '}
                    <span className="font-semibold text-failed-fg">due {fmtDate(inv.dueDate, { day: 'numeric', month: 'short' })}</span>
                  </p>
                </div>
                <RemindButtons user={user} invoice={inv} showToast={showToast} />
              </li>
            ))}
          </ul>
        )}
        {overdue.length > 5 && (
          <button type="button" onClick={() => onOpen?.('overdue')} className="mt-2 min-h-11 text-sm font-bold text-forest underline">
            See all {overdue.length} overdue invoices
          </button>
        )}
      </div>

      <div className="flex flex-wrap gap-2 border-t border-rule px-6 py-4">
        <button type="button" onClick={() => onOpen?.('recurring')}
          className="inline-flex min-h-11 items-center gap-2 rounded-[12px] bg-cream px-4 text-sm font-bold text-ink hover:bg-sand">
          <RepeatIcon className="h-4 w-4" />Recurring invoices
        </button>
        <button type="button" onClick={() => onOpen?.('import')}
          className="inline-flex min-h-11 items-center gap-2 rounded-[12px] bg-cream px-4 text-sm font-bold text-ink hover:bg-sand">
          <UploadIcon className="h-4 w-4" />Bulk invoices from CSV
        </button>
      </div>
    </section>
  );
}
