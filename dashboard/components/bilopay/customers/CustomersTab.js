'use client';
import { useEffect, useState } from 'react';
import { collection, onSnapshot, limit, query } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { apiFetch } from '@/lib/api';
import { AlertIcon, CheckIcon, PendingIcon, BanIcon, UsersIcon, XIcon } from '../Icons';
import { kes, maskPhone, fmtDate } from '../format';

const millis = (v) => (v?.toMillis ? v.toMillis() : v ? new Date(v).getTime() : 0);
const SORTS = [
  { id: 'outstanding', label: 'Most owed', fn: (a, b) => (b.outstanding || 0) - (a.outstanding || 0) },
  { id: 'recent', label: 'Recently paid', fn: (a, b) => millis(b.lastPaymentAt) - millis(a.lastPaymentAt) },
  { id: 'name', label: 'Name', fn: (a, b) => String(a.name || '').localeCompare(String(b.name || '')) },
];

const INV_STATUS = {
  paid: { icon: CheckIcon, text: 'Paid', cls: 'text-success-fg' },
  partial: { icon: PendingIcon, text: 'Partial', cls: 'text-pending-fg' },
  sent: { icon: PendingIcon, text: 'Unpaid', cls: 'text-pending-fg' },
  cancelled: { icon: BanIcon, text: 'Cancelled', cls: 'text-muted' },
};

// Customers are created automatically from invoices; totals come from the server.
export default function CustomersTab({ user, showToast }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('outstanding');
  const [selected, setSelected] = useState(null);

  useEffect(() => {
    if (!user) return undefined;
    return onSnapshot(query(collection(db, 'users', user.uid, 'customers'), limit(1000)),
      (snap) => { setRows(snap.docs.map((d) => ({ id: d.id, ...d.data() }))); setError(null); },
      () => setError('Couldn’t load customers'));
  }, [user]);

  const term = search.trim().toLowerCase();
  const list = (rows || [])
    .filter((c) => (c.invoiceCount || 0) > 0)
    .filter((c) => !term || [c.name, c.email, c.phone].some((v) => String(v || '').toLowerCase().includes(term)))
    .sort(SORTS.find((s) => s.id === sort).fn);
  const owed = (rows || []).reduce((s, c) => s + (c.outstanding || 0), 0);

  if (error) return <p role="alert" className="rounded-[20px] bg-failed-bg/60 px-5 py-4 text-sm text-failed-fg">{error}. Refresh the page to try again.</p>;
  if (rows === null) return <div className="flex justify-center py-20" role="status" aria-label="Loading customers"><div className="h-8 w-8 animate-spin rounded-full border-2 border-forest border-t-transparent" /></div>;

  return (
    <div className={`grid gap-6 ${selected ? 'lg:grid-cols-5' : ''}`}>
      <section aria-labelledby="cust-title" className={`min-w-0 overflow-hidden rounded-[24px] border border-line bg-card ${selected ? 'lg:col-span-3' : ''}`}>
        <header className="space-y-3 border-b border-rule px-5 py-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="cust-title" className="font-display text-2xl font-extrabold text-ink">Customers</h2>
            <span className="text-sm text-muted">{list.length} · {kes(owed)} outstanding</span>
          </div>
          <div className="flex flex-wrap gap-2">
            <label htmlFor="cust-search" className="sr-only">Search customers</label>
            <input id="cust-search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name, email or phone"
              className="h-11 min-w-[200px] flex-1 rounded-[14px] border border-line px-3 text-sm text-ink outline-none focus:border-forest focus:ring-[3px] focus:ring-lime" />
            <label htmlFor="cust-sort" className="sr-only">Sort</label>
            <select id="cust-sort" value={sort} onChange={(e) => setSort(e.target.value)} className="h-11 rounded-[14px] border border-line bg-card px-3 text-sm text-ink">
              {SORTS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </select>
          </div>
        </header>

        {list.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <UsersIcon className="mx-auto mb-3 h-10 w-10 text-muted" />
            <p className="text-sm font-medium text-muted">{term ? 'No customers match your search' : 'Customers appear here when you send your first invoice.'}</p>
          </div>
        ) : (
          <ul className="divide-y divide-rule">
            {list.map((c) => (
              <li key={c.id}>
                <button type="button" onClick={() => setSelected(selected === c.id ? null : c.id)} aria-expanded={selected === c.id}
                  className={`grid min-h-[64px] w-full grid-cols-[1fr_auto] items-center gap-3 px-5 py-3 text-left transition-colors ${selected === c.id ? 'bg-success-bg/50' : 'hover:bg-tint'}`}>
                  <span className="min-w-0">
                    <span className="block truncate font-semibold text-ink">{c.name || 'Unnamed'}</span>
                    <span className="block truncate text-sm text-muted">{c.email || maskPhone(c.phone)} · {c.invoiceCount} invoice{c.invoiceCount === 1 ? '' : 's'}
                      {c.lastPaymentAt ? ` · paid ${fmtDate(c.lastPaymentAt, { day: 'numeric', month: 'short' })}` : ''}</span>
                  </span>
                  <span className="text-right">
                    <span className={`block font-bold whitespace-nowrap ${c.outstanding > 0 ? 'text-ink' : 'text-success-fg'}`}>{c.outstanding > 0 ? kes(c.outstanding) : 'Paid up'}</span>
                    {c.overdueCount > 0 && <span className="inline-flex items-center gap-1 text-xs font-bold text-failed-fg"><AlertIcon className="h-3.5 w-3.5" />{c.overdueCount} overdue</span>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {selected && <CustomerDetail key={selected} user={user} id={selected} summary={rows.find((r) => r.id === selected)} onClose={() => setSelected(null)} showToast={showToast} />}
    </div>
  );
}

function CustomerDetail({ user, id, summary, onClose, showToast }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(null);

  useEffect(() => {
    let live = true;
    apiFetch(user, `/api/customers/${id}`).then((d) => live && setData(d)).catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, [user, id]);

  async function toggle(channel, value) {
    setSaving(channel);
    try {
      await apiFetch(user, `/api/customers/${id}/preferences`, { method: 'PUT', body: { [`${channel}OptOut`]: value } });
      showToast(value ? `${channel === 'sms' ? 'SMS' : 'Email'} reminders turned off for this customer` : `${channel === 'sms' ? 'SMS' : 'Email'} reminders turned back on`);
    } catch (e) { showToast(e.message, 'error'); }
    finally { setSaving(null); }
  }

  const c = summary || data?.customer || {};
  return (
    <aside aria-labelledby="cust-detail-title" className="min-w-0 rounded-[24px] border border-line bg-card lg:col-span-2 lg:sticky lg:top-8 lg:self-start">
      <header className="flex items-start justify-between gap-3 border-b border-rule px-5 py-4">
        <div className="min-w-0">
          <h3 id="cust-detail-title" className="truncate font-display text-xl font-extrabold text-ink">{c.name || 'Customer'}</h3>
          <p className="truncate text-sm text-muted">{[c.email, c.phone && maskPhone(c.phone)].filter(Boolean).join(' · ')}</p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close customer details" className="flex h-11 w-11 items-center justify-center rounded-[12px] text-muted hover:bg-cream"><XIcon className="h-5 w-5" /></button>
      </header>

      <div className="space-y-5 px-5 py-4">
        <dl className="grid grid-cols-2 gap-2">
          <div className="rounded-[14px] bg-tint p-3"><dt className="text-xs font-bold text-muted">Total paid</dt><dd className="font-bold text-success-fg">{kes(c.totalPaid)}</dd></div>
          <div className="rounded-[14px] bg-tint p-3"><dt className="text-xs font-bold text-muted">Outstanding</dt><dd className="font-bold text-ink">{kes(c.outstanding)}</dd></div>
          <div className="rounded-[14px] bg-tint p-3"><dt className="text-xs font-bold text-muted">Invoiced</dt><dd className="font-bold text-ink">{kes(c.totalInvoiced)}</dd></div>
          <div className="rounded-[14px] bg-tint p-3"><dt className="text-xs font-bold text-muted">Last payment</dt><dd className="font-bold text-ink">{c.lastPaymentAt ? fmtDate(c.lastPaymentAt) : '—'}</dd></div>
        </dl>

        <fieldset>
          <legend className="mb-2 text-xs font-bold uppercase tracking-[0.12em] text-muted">Payment reminders</legend>
          {[['email', 'Email reminders', c.emailOptOut], ['sms', 'SMS reminders', c.smsOptOut]].map(([ch, label, off]) => (
            <label key={ch} className="flex min-h-11 items-center justify-between gap-3 text-[15px] text-ink">
              <span>{label}{off && c[`${ch}OptOutSource`] === 'customer_link' ? <span className="block text-xs text-muted">Turned off by the customer</span> : null}</span>
              <input type="checkbox" role="switch" checked={!off} disabled={saving === ch} onChange={(e) => toggle(ch, !e.target.checked)} className="h-5 w-5 accent-forest" />
            </label>
          ))}
        </fieldset>

        {error ? <p role="alert" className="text-sm text-failed-fg">{error}</p> : !data ? <p role="status" className="text-sm text-muted">Loading history…</p> : (
          <>
            <div>
              <h4 className="mb-2 text-xs font-bold uppercase tracking-[0.12em] text-muted">Invoices</h4>
              <ul className="divide-y divide-rule text-sm">
                {data.invoices.map((i) => {
                  const st = INV_STATUS[i.status] || INV_STATUS.sent;
                  const Icon = st.icon;
                  return (
                    <li key={i.id} className="flex items-center justify-between gap-2 py-2">
                      <span className="min-w-0"><span className="font-mono text-xs text-ink">{i.invoiceNumber}</span>{i.reference ? <span className="text-muted"> · {i.reference}</span> : null}
                        <span className="block text-xs text-muted">Due {fmtDate(i.dueDate)}</span></span>
                      <span className="text-right">
                        <span className="block font-semibold text-ink">{kes(i.amountDue)}</span>
                        <span className={`inline-flex items-center gap-1 text-xs font-bold ${st.cls}`}><Icon className="h-3.5 w-3.5" />{i.status === 'partial' ? `${kes(i.balance)} left` : st.text}</span>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
            <div>
              <h4 className="mb-2 text-xs font-bold uppercase tracking-[0.12em] text-muted">Payment history</h4>
              {data.payments.length === 0 ? <p className="text-sm text-muted">No payments yet.</p> : (
                <ul className="divide-y divide-rule text-sm">
                  {data.payments.map((p, k) => (
                    <li key={k} className="flex items-center justify-between gap-2 py-2">
                      <span><span className="font-semibold text-ink">{kes(p.amount)}</span><span className="block text-xs text-muted">{p.at ? fmtDate(p.at) : ''} · {p.invoiceNumber}</span></span>
                      <span className="font-mono text-xs text-muted">{p.receiptNumber || '—'}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
