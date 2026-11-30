'use client';
import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import ExportButtons from './ExportButtons';
import RefundModal from './RefundModal';
import { AlertIcon, BanIcon, CheckIcon, PendingIcon } from '../Icons';
import { kes, todayYmd, fmtDate } from '../format';

const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
function presets(today) {
  const firstThis = `${today.slice(0, 7)}-01`;
  const lastPrev = addDays(firstThis, -1);
  return [
    { id: '7', label: 'Last 7 days', from: addDays(today, -6), to: today },
    { id: '30', label: 'Last 30 days', from: addDays(today, -29), to: today },
    { id: 'month', label: 'This month', from: firstThis, to: today },
    { id: 'prev', label: 'Last month', from: `${lastPrev.slice(0, 7)}-01`, to: lastPrev },
  ];
}

const PAY_STATUS = {
  success: { icon: CheckIcon, cls: 'text-success-fg' },
  pending: { icon: PendingIcon, cls: 'text-pending-fg' },
  failed: { icon: AlertIcon, cls: 'text-failed-fg' },
  timed_out: { icon: AlertIcon, cls: 'text-failed-fg' },
};
const REFUND_LABEL = { duplicate: 'Paid twice', overpaid: 'Paid too much', cancelled_service: 'Service cancelled', customer_request: 'Customer asked', other: 'Other' };

const TONE = { ink: 'text-ink', 'pending-fg': 'text-pending-fg', 'failed-fg': 'text-failed-fg' };
function Stat({ label, value, sub, tone = 'ink', hero = false }) {
  return (
    <div className={`rounded-[20px] border p-5 ${hero ? 'border-forest bg-forest text-white' : 'border-line bg-card'}`}>
      <p className={`text-xs font-bold uppercase tracking-[0.12em] ${hero ? 'text-white/80' : 'text-muted'}`}>{label}</p>
      <p className={`mt-1 font-display text-[26px] font-extrabold leading-tight ${hero ? 'text-lime' : TONE[tone]}`}>{value}</p>
      {sub && <p className={`mt-0.5 text-sm ${hero ? 'text-white/80' : 'text-muted'}`}>{sub}</p>}
    </div>
  );
}

// Reports: date range, reconciliation summary, exports, payments and refunds.
export default function ReportsTab({ user, showToast }) {
  const today = todayYmd();
  const P = presets(today);
  const [preset, setPreset] = useState('30');
  const [range, setRange] = useState({ from: P[1].from, to: P[1].to });
  const [draft, setDraft] = useState(range);
  const [result, setResult] = useState({ key: null, data: null, error: null });
  const [nonce, setNonce] = useState(0); // bump to reload after a refund change
  const [refunding, setRefunding] = useState(null);
  const [busyRefund, setBusyRefund] = useState(null);
  const [filter, setFilter] = useState('all');

  const key = `${range.from}|${range.to}|${nonce}`;
  useEffect(() => {
    let live = true;
    apiFetch(user, `/api/reports/summary?${new URLSearchParams(range)}`)
      .then((d) => live && setResult({ key, data: d, error: null }))
      .catch((e) => live && setResult((r) => ({ key, data: r.data, error: e.message })));
    return () => { live = false; };
  }, [user, range, key]);
  const reload = () => setNonce((n) => n + 1);
  const loading = result.key !== key;
  const data = result.error ? null : result.data;
  const error = result.key === key ? result.error : null;

  function pick(p) { setPreset(p.id); setDraft({ from: p.from, to: p.to }); setRange({ from: p.from, to: p.to }); }
  function apply(e) {
    e.preventDefault();
    if (!draft.from || !draft.to) return;
    setPreset('custom'); setRange({ ...draft });
  }
  async function setStatus(r, status) {
    setBusyRefund(r.id);
    try {
      await apiFetch(user, `/api/refunds/${r.id}`, { method: 'PATCH', body: { status } });
      showToast(status === 'completed' ? 'Refund marked as sent' : 'Refund cancelled');
      reload();
    } catch (e) { showToast(e.message, 'error'); }
    finally { setBusyRefund(null); }
  }

  const s = data?.summary;
  const payments = (data?.payments || []).filter((p) => filter === 'all' || (filter === 'unmatched' ? p.status === 'success' && !p.matched : filter === 'failed' ? ['failed', 'timed_out'].includes(p.status) : p.status === filter));

  return (
    <div className="space-y-6">
      {refunding && <RefundModal user={user} payment={refunding} onClose={() => setRefunding(null)} onDone={(msg) => { setRefunding(null); showToast(msg); reload(); }} />}

      <section aria-label="Date range" className="rounded-[24px] border border-line bg-card p-5">
        <div className="flex flex-wrap gap-2">
          {P.map((p) => (
            <button key={p.id} type="button" onClick={() => pick(p)} aria-pressed={preset === p.id}
              className={`min-h-11 rounded-full px-4 text-sm font-bold transition-colors ${preset === p.id ? 'bg-forest text-lime' : 'bg-cream text-muted hover:bg-sand'}`}>{p.label}</button>
          ))}
        </div>
        <form onSubmit={apply} className="mt-4 flex flex-wrap items-end gap-3">
          <div><label htmlFor="rep-from" className="mb-1 block text-sm font-bold text-ink">From</label>
            <input id="rep-from" type="date" max={today} value={draft.from} onChange={(e) => setDraft((d) => ({ ...d, from: e.target.value }))} className="h-11 rounded-[12px] border border-line px-3 text-sm" /></div>
          <div><label htmlFor="rep-to" className="mb-1 block text-sm font-bold text-ink">To</label>
            <input id="rep-to" type="date" max={today} min={draft.from} value={draft.to} onChange={(e) => setDraft((d) => ({ ...d, to: e.target.value }))} className="h-11 rounded-[12px] border border-line px-3 text-sm" /></div>
          <button type="submit" className="min-h-11 rounded-[12px] border border-forest px-4 text-sm font-bold text-forest hover:bg-forest hover:text-lime">Show</button>
          <div className="ml-auto"><ExportButtons user={user} range={range} showToast={showToast} /></div>
        </form>
      </section>

      {error ? (
        <p role="alert" className="rounded-[20px] bg-failed-bg/60 px-5 py-4 text-sm text-failed-fg">{error}</p>
      ) : !data ? (
        <div className="flex justify-center py-16" role="status" aria-label="Loading report"><div className="h-8 w-8 animate-spin rounded-full border-2 border-forest border-t-transparent" /></div>
      ) : (
        <>
          <p className="text-sm text-muted" aria-live="polite">{fmtDate(data.range.from)} to {fmtDate(data.range.to)} · {data.range.days} day{data.range.days === 1 ? '' : 's'}{loading ? ' · updating…' : ''}</p>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Stat hero label="Total collected" value={kes(s.collected.amount)} sub={`${s.collected.count} successful payment${s.collected.count === 1 ? '' : 's'}`} />
            <Stat label="Net after refunds" value={kes(s.net)} sub={s.refunded.amount ? `${kes(s.refunded.amount)} refunded` : 'No refunds'} />
            <Stat label="Pending" value={s.pending.count} sub={kes(s.pending.amount)} tone="pending-fg" />
            <Stat label="Failed" value={s.failed.count} sub={kes(s.failed.amount)} tone="failed-fg" />
          </div>

          <section aria-labelledby="recon-title" className="rounded-[24px] border border-line bg-card">
            <h2 id="recon-title" className="px-6 pt-5 font-display text-2xl font-extrabold text-ink">Reconciliation</h2>
            <dl className="divide-y divide-rule px-6 py-3 text-[15px]">
              {[
                ['Payments matched to invoices', s.matched.count, s.matched.amount, CheckIcon, 'text-success-fg'],
                ['Payments not matched to an invoice', s.unmatched.count, s.unmatched.amount, AlertIcon, 'text-pending-fg'],
                ['Still pending', s.pending.count, s.pending.amount, PendingIcon, 'text-pending-fg'],
                ['Failed or timed out (not collected)', s.failed.count, s.failed.amount, BanIcon, 'text-failed-fg'],
                ['Refunded', s.refunded.count, s.refunded.amount, RefundDot, 'text-muted'],
                ...(s.refunded.pendingCount ? [['Refunds still to send', s.refunded.pendingCount, s.refunded.pendingAmount, PendingIcon, 'text-pending-fg']] : []),
              ].map(([label, count, amount, Icon, cls]) => (
                <div key={label} className="flex flex-wrap items-center justify-between gap-2 py-3">
                  <dt className="flex items-center gap-2 text-ink"><Icon className={`h-4 w-4 ${cls}`} />{label}</dt>
                  <dd className="text-right"><span className="text-muted">{count} · </span><strong className="text-ink">{kes(amount)}</strong></dd>
                </div>
              ))}
              <div className="flex flex-wrap items-center justify-between gap-2 py-3">
                <dt className="font-bold text-ink">Invoices issued in this period</dt>
                <dd className="text-right"><span className="text-muted">{s.invoiced.count} · </span><strong className="text-ink">{kes(s.invoiced.amount)}</strong>
                  <span className="block text-sm text-muted">{kes(s.invoiced.outstanding)} still outstanding</span></dd>
              </div>
            </dl>
            <p className="border-t border-rule px-6 py-3 text-xs text-muted">Only successful payments count as collected. These totals use the same rules as the Overview.</p>
          </section>

          <section aria-labelledby="rep-pay-title" className="overflow-hidden rounded-[24px] border border-line bg-card">
            <header className="flex flex-wrap items-center justify-between gap-3 px-6 py-5">
              <h2 id="rep-pay-title" className="font-display text-2xl font-extrabold text-ink">Payments</h2>
              <div className="flex flex-wrap gap-1.5">
                {[['all', 'All'], ['success', 'Paid'], ['unmatched', 'Not matched'], ['pending', 'Pending'], ['failed', 'Failed']].map(([id, l]) => (
                  <button key={id} type="button" onClick={() => setFilter(id)} aria-pressed={filter === id}
                    className={`min-h-9 rounded-full px-3 text-[13px] font-bold ${filter === id ? 'bg-forest text-lime' : 'bg-cream text-muted hover:bg-sand'}`}>{l}</button>
                ))}
              </div>
            </header>
            {payments.length === 0 ? <p className="px-6 pb-10 text-center text-sm text-muted">No payments here for this period.</p> : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[720px] text-sm">
                  <thead><tr className="border-y border-rule bg-tint text-left text-xs uppercase tracking-[0.12em] text-muted">
                    <th className="px-4 py-3">Date</th><th className="px-4 py-3">Receipt</th><th className="px-4 py-3">Phone</th><th className="px-4 py-3">Invoice</th>
                    <th className="px-4 py-3">Status</th><th className="px-4 py-3 text-right">Amount</th><th className="px-4 py-3"><span className="sr-only">Action</span></th>
                  </tr></thead>
                  <tbody>
                    {payments.map((p) => {
                      const st = PAY_STATUS[p.status] || PAY_STATUS.pending;
                      const Icon = st.icon;
                      return (
                        <tr key={p.id} className="border-b border-rule last:border-0">
                          <td className="px-4 py-3 whitespace-nowrap text-ink">{fmtDate(p.date, { day: 'numeric', month: 'short' })} <span className="text-muted">{p.time}</span></td>
                          <td className="px-4 py-3 font-mono text-xs text-ink">{p.receipt || '—'}</td>
                          <td className="px-4 py-3 font-mono text-xs text-muted">{p.phone || '—'}</td>
                          <td className="px-4 py-3 text-xs">{p.invoiceNumber ? <span className="font-mono text-ink">{p.invoiceNumber}</span> : p.status === 'success' ? <span className="text-pending-fg">Not matched</span> : '—'}</td>
                          <td className="px-4 py-3"><span className={`inline-flex items-center gap-1 font-semibold ${st.cls}`}><Icon className="h-4 w-4" />{p.statusLabel}</span>
                            {p.reason && <span className="block text-xs text-muted">{p.reason}</span>}
                            {p.refunded > 0 && <span className="block text-xs text-muted">Refunded {kes(p.refunded)}</span>}</td>
                          <td className="px-4 py-3 text-right font-bold whitespace-nowrap text-ink">{kes(p.amount)}</td>
                          <td className="px-4 py-3 text-right">{p.refundable > 0 && (
                            <button type="button" onClick={() => setRefunding(p)} aria-label={`Refund ${p.receipt || 'payment'} of ${kes(p.amount)}`}
                              className="min-h-11 rounded-[12px] border border-line px-3 text-sm font-bold text-ink hover:border-forest">Refund</button>)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {data.paymentsTotal > data.paymentsShown && <p className="border-t border-rule px-6 py-3 text-sm text-muted">Showing the latest {data.paymentsShown} of {data.paymentsTotal}. Export to see them all.</p>}
              </div>
            )}
          </section>

          <section aria-labelledby="rep-ref-title" className="rounded-[24px] border border-line bg-card">
            <h2 id="rep-ref-title" className="px-6 pt-5 font-display text-2xl font-extrabold text-ink">Refunds</h2>
            <p className="px-6 text-sm text-muted">Recorded refunds. BiloPay doesn’t send money back; you do that from your M-Pesa.</p>
            {data.refunds.length === 0 ? <p className="px-6 py-8 text-center text-sm text-muted">No refunds in this period.</p> : (
              <ul className="mt-3 divide-y divide-rule border-t border-rule">
                {data.refunds.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-6 py-3">
                    <div className="min-w-0">
                      <p className="font-semibold text-ink">{kes(r.amount)} <span className="font-normal text-muted">· {REFUND_LABEL[r.reason] || r.reason}</span></p>
                      <p className="text-xs text-muted">{fmtDate(r.date)} · {r.receipt || 'payment'}{r.invoiceNumber ? ` · ${r.invoiceNumber}` : ''}{r.note ? ` · ${r.note}` : ''}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-bold ${r.status === 'completed' ? 'bg-success-bg text-success-fg' : r.status === 'pending' ? 'bg-pending-bg text-pending-fg' : 'bg-cream text-muted'}`}>
                        {r.status === 'completed' ? <CheckIcon className="h-3.5 w-3.5" /> : r.status === 'pending' ? <PendingIcon className="h-3.5 w-3.5" /> : <BanIcon className="h-3.5 w-3.5" />}
                        {r.status === 'completed' ? 'Refunded manually' : r.status === 'pending' ? 'To send' : 'Cancelled'}
                      </span>
                      {r.status === 'pending' && <button type="button" disabled={busyRefund === r.id} onClick={() => setStatus(r, 'completed')} className="min-h-11 rounded-[12px] bg-forest px-3 text-sm font-bold text-lime disabled:opacity-50">Mark as sent</button>}
                      {r.status !== 'cancelled' && <button type="button" disabled={busyRefund === r.id} onClick={() => setStatus(r, 'cancelled')} className="min-h-11 rounded-[12px] border border-line px-3 text-sm font-bold text-ink hover:border-failed-fg hover:text-failed-fg disabled:opacity-50">Cancel</button>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function RefundDot({ className }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}><path d="M9 14 4 9l5-5" /><path d="M4 9h11a5 5 0 0 1 0 10h-3" /></svg>;
}
