'use client';
import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import ExportButtons from './ExportButtons';
import { AlertIcon, BanIcon, CheckIcon, PendingIcon } from '../Icons';
import { kes, todayYmd } from '../format';

const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

// Overview card: last 30 days matched / pending / failed, plus exports.
export default function ReconciliationCard({ user, showToast, onOpen, refreshKey }) {
  const today = todayYmd();
  const range = { from: addDays(today, -29), to: today };
  const [s, setS] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    let live = true;
    apiFetch(user, `/api/reports/summary?${new URLSearchParams(range)}`)
      .then((d) => live && (setS(d.summary), setError(null)))
      .catch((e) => live && setError(e.message));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, refreshKey, range.from]);

  const rows = s ? [
    ['Matched', s.matched.count, CheckIcon, 'text-success-fg'],
    ['Not matched', s.unmatched.count, AlertIcon, 'text-pending-fg'],
    ['Pending', s.pending.count, PendingIcon, 'text-pending-fg'],
    ['Failed', s.failed.count, BanIcon, 'text-failed-fg'],
  ] : [];

  return (
    <section aria-labelledby="recon-card-title" className="rounded-[24px] border border-line bg-card">
      <header className="flex flex-wrap items-baseline justify-between gap-2 px-6 pt-5">
        <h2 id="recon-card-title" className="font-display text-2xl font-extrabold text-ink">Reconciliation</h2>
        <span className="text-sm text-muted">Last 30 days</span>
      </header>
      <div className="px-6 py-4">
        {error ? <p role="alert" className="text-sm text-failed-fg">{error}</p>
          : !s ? <p role="status" className="text-sm text-muted">Loading…</p> : (
            <>
              <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {rows.map(([label, count, Icon, cls]) => (
                  <div key={label} className="rounded-[14px] bg-tint p-3">
                    <dt className={`flex items-center gap-1 text-xs font-bold ${cls}`}><Icon className="h-3.5 w-3.5" />{label}</dt>
                    <dd className="font-display text-2xl font-extrabold text-ink">{count}</dd>
                  </div>
                ))}
              </dl>
              <p className="mt-3 text-sm text-muted">Collected <strong className="text-ink">{kes(s.collected.amount)}</strong>{s.refunded.amount ? <> · refunded {kes(s.refunded.amount)}</> : null}</p>
            </>
          )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-rule px-6 py-4">
        <ExportButtons user={user} range={range} showToast={showToast} compact />
        <button type="button" onClick={onOpen} className="min-h-11 text-sm font-bold text-forest underline">Open reports</button>
      </div>
    </section>
  );
}
