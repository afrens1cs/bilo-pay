'use client';
import { useEffect, useId, useState } from 'react';
import { collection, onSnapshot, limit, query } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { apiFetch } from '@/lib/api';
import Modal, { ui, Spinner } from '../Modal';
import { FormAlert } from '../auth/FormBits';
import { BanIcon, CheckIcon, PendingIcon, PlusIcon, RepeatIcon, XIcon } from '../Icons';
import { kes, fmtDate, todayYmd } from '../format';

const UNIT_LABEL = { day: 'day', week: 'week', month: 'month' };
const every = (iv) => (iv.every === 1 ? `Every ${UNIT_LABEL[iv.unit]}` : `Every ${iv.every} ${UNIT_LABEL[iv.unit]}s`);

function StatusTag({ s }) {
  const map = {
    active: { icon: CheckIcon, text: 'Active', cls: 'bg-success-bg text-success-fg' },
    paused: { icon: PendingIcon, text: 'Paused', cls: 'bg-pending-bg text-pending-fg' },
    ended:  { icon: BanIcon, text: 'Ended', cls: 'bg-cream text-muted' },
  };
  const m = map[s.status] || map[s.active ? 'active' : 'paused'];
  const Icon = m.icon;
  return <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-bold ${m.cls}`}><Icon className="h-3.5 w-3.5" />{m.text}</span>;
}

// Recurring invoice schedules: list, pause/resume, delete, and create.
export default function RecurringPanel({ user, showToast, startOpen = false, openSignal = 0 }) {
  const [items, setItems] = useState(null);
  const [error, setError] = useState(null);
  const [showNew, setShowNew] = useState(startOpen);
  const [busyId, setBusyId] = useState(null);
  const [confirmId, setConfirmId] = useState(null);
  const [seenSignal, setSeenSignal] = useState(openSignal);
  if (openSignal !== seenSignal) { setSeenSignal(openSignal); if (openSignal) setShowNew(true); }

  useEffect(() => {
    if (!user) return undefined;
    return onSnapshot(query(collection(db, 'users', user.uid, 'recurring'), limit(200)),
      (snap) => { setItems(snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => String(a.nextRunDate).localeCompare(String(b.nextRunDate)))); setError(null); },
      () => setError('Couldn’t load your recurring invoices'));
  }, [user]);

  async function act(s, body, okText) {
    setBusyId(s.id);
    try {
      if (body === 'delete') await apiFetch(user, `/api/recurring/${s.id}`, { method: 'DELETE' });
      else await apiFetch(user, `/api/recurring/${s.id}`, { method: 'PATCH', body });
      showToast(okText);
      setConfirmId(null);
    } catch (e) { showToast(e.message, 'error'); }
    finally { setBusyId(null); }
  }

  return (
    <section aria-labelledby="recurring-title" className="rounded-[24px] border border-line bg-card">
      {showNew && <RecurringModal user={user} onClose={() => setShowNew(false)} onSaved={(r) => { setShowNew(false); showToast(`Schedule saved. First invoice on ${fmtDate(r.nextRunDate)}`); }} />}
      <header className="flex flex-wrap items-center justify-between gap-3 px-6 py-5">
        <div>
          <h2 id="recurring-title" className="flex items-center gap-2 font-display text-2xl font-extrabold text-ink"><RepeatIcon className="h-5 w-5" />Recurring invoices</h2>
          <p className="text-sm text-muted">Issued automatically every morning they’re due.</p>
        </div>
        <button type="button" onClick={() => setShowNew(true)} className="inline-flex min-h-11 items-center gap-1.5 rounded-[14px] bg-forest px-4 text-sm font-bold text-lime hover:bg-forest-2">
          <PlusIcon className="h-4 w-4" />New schedule
        </button>
      </header>

      {error ? (
        <p role="alert" className="mx-6 mb-6 rounded-[14px] bg-failed-bg/60 px-4 py-3 text-sm text-failed-fg">{error}. Refresh to try again.</p>
      ) : items === null ? (
        <p role="status" className="px-6 pb-6 text-sm text-muted">Loading…</p>
      ) : items.length === 0 ? (
        <div className="px-6 pb-8 text-center">
          <p className="text-sm text-muted">No recurring invoices yet. Use one for monthly fees, rent or subscriptions.</p>
        </div>
      ) : (
        <ul className="divide-y divide-rule border-t border-rule">
          {items.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 px-6 py-4">
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2 font-semibold text-ink">{s.name}<StatusTag s={s} /></p>
                <p className="text-sm text-muted">
                  {s.template?.parentName} · {kes(s.template?.amountDue)} · {every(s.interval)}
                  {s.active ? <> · next <strong className="text-ink">{fmtDate(s.nextRunDate)}</strong></> : null}
                  {s.endDate ? <> · ends {fmtDate(s.endDate)}</> : null}
                  {s.runCount ? <> · {s.runCount} issued</> : null}
                </p>
              </div>
              {confirmId === s.id ? (
                <div className="flex items-center gap-2" role="group" aria-label="Confirm delete">
                  <span className="text-sm text-ink">Delete? Issued invoices stay.</span>
                  <button type="button" disabled={busyId === s.id} onClick={() => act(s, 'delete', 'Schedule deleted')} className="min-h-11 rounded-[12px] bg-failed-fg px-3 text-sm font-bold text-white">Delete</button>
                  <button type="button" onClick={() => setConfirmId(null)} className="min-h-11 rounded-[12px] border border-line px-3 text-sm font-bold text-ink">Keep</button>
                </div>
              ) : (
                <div className="flex gap-2">
                  {s.status !== 'ended' && (
                    <button type="button" disabled={busyId === s.id} onClick={() => act(s, { active: !s.active }, s.active ? 'Schedule paused' : 'Schedule resumed')}
                      className="min-h-11 rounded-[12px] border border-line px-3 text-sm font-bold text-ink hover:border-forest disabled:opacity-50">
                      {busyId === s.id ? 'Saving…' : s.active ? 'Pause' : 'Resume'}
                    </button>
                  )}
                  <button type="button" onClick={() => setConfirmId(s.id)} aria-label={`Delete schedule ${s.name}`}
                    className="flex min-h-11 min-w-11 items-center justify-center rounded-[12px] border border-line text-muted hover:border-failed-fg hover:text-failed-fg">
                    <XIcon className="h-4 w-4" />
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function RecurringModal({ user, onClose, onSaved }) {
  const id = useId();
  const [f, setF] = useState({ name: '', customerName: '', customerEmail: '', customerPhone: '', reference: '', unit: 'month', every: 1, startDate: todayYmd(), endDate: '', dueInDays: 7, email: true, sms: false });
  const [items, setItems] = useState([{ description: '', amount: '' }]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const total = items.reduce((s, i) => s + (parseInt(String(i.amount).replace(/,/g, ''), 10) || 0), 0);
  const fe = (k) => fieldErrors[k] && <p id={`${id}-${k}-err`} className="mt-1 text-sm font-semibold text-failed-fg">{fieldErrors[k]}</p>;
  const desc = (k) => (fieldErrors[k] ? `${id}-${k}-err` : undefined);

  async function save() {
    setBusy(true); setError(''); setFieldErrors({});
    try {
      const r = await apiFetch(user, '/api/recurring', { method: 'POST', body: {
        name: f.name,
        template: { customerName: f.customerName, customerEmail: f.customerEmail, customerPhone: f.customerPhone, reference: f.reference, lineItems: items },
        interval: { unit: f.unit, every: Number(f.every) }, startDate: f.startDate, endDate: f.endDate || null,
        dueInDays: Number(f.dueInDays), send: { email: f.email, sms: f.sms },
      } });
      onSaved(r);
    } catch (e) {
      setError(e.message);
      setFieldErrors(e.fieldErrors || {});
      setBusy(false);
    }
  }

  return (
    <Modal titleId={`${id}-t`} eyebrow="Recurring invoice" title="New schedule" subtitle="We’ll issue and send a copy of this invoice on each date."
      onClose={onClose} busy={busy} alert={error ? <FormAlert>{error}</FormAlert> : null}
      footer={<>
        <button type="button" onClick={onClose} disabled={busy} className={ui.secondary}>Cancel</button>
        <button type="button" onClick={save} disabled={busy} aria-busy={busy || undefined} className={ui.primary}>{busy ? <><Spinner />Saving…</> : 'Save schedule'}</button>
      </>}>
      <div className="space-y-6">
        <section className="space-y-4" aria-labelledby={`${id}-c`}>
          <h3 id={`${id}-c`} className={ui.section}>Customer</h3>
          <div><label htmlFor={`${id}-n`} className={ui.label}>Name</label>
            <input id={`${id}-n`} value={f.customerName} onChange={set('customerName')} aria-invalid={!!fieldErrors.customerName} aria-describedby={desc('customerName')} className={ui.input} />{fe('customerName')}</div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div><label htmlFor={`${id}-e`} className={ui.label}>Email</label>
              <input id={`${id}-e`} type="email" inputMode="email" value={f.customerEmail} onChange={set('customerEmail')} aria-invalid={!!fieldErrors.customerEmail} aria-describedby={desc('customerEmail')} className={ui.input} />{fe('customerEmail')}</div>
            <div><label htmlFor={`${id}-p`} className={ui.label}>Phone</label>
              <input id={`${id}-p`} type="tel" inputMode="tel" value={f.customerPhone} onChange={set('customerPhone')} placeholder="0712 345 678" aria-invalid={!!fieldErrors.customerPhone} aria-describedby={desc('customerPhone')} className={`${ui.input} font-mono`} />{fe('customerPhone')}</div>
          </div>
        </section>

        <section className="space-y-3" aria-labelledby={`${id}-i`}>
          <h3 id={`${id}-i`} className={ui.section}>Invoice</h3>
          <div><label htmlFor={`${id}-r`} className={ui.label}>For <span className="font-normal text-muted">(optional)</span></label>
            <input id={`${id}-r`} value={f.reference} onChange={set('reference')} placeholder="Monthly tuition" className={ui.input} /></div>
          {items.map((it, i) => (
            <div key={i} className="flex gap-2">
              <input aria-label={`Item ${i + 1} description`} value={it.description} onChange={(e) => setItems((xs) => xs.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))} placeholder="Description" className={`${ui.input} min-w-0 flex-1`} />
              <input aria-label={`Item ${i + 1} amount in KES`} inputMode="numeric" value={it.amount} onChange={(e) => setItems((xs) => xs.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} placeholder="0" className={`${ui.input} w-28 text-right font-mono`} />
              {items.length > 1 && <button type="button" onClick={() => setItems((xs) => xs.filter((_, j) => j !== i))} aria-label={`Remove item ${i + 1}`} className={ui.iconBtn}><XIcon className="h-5 w-5" /></button>}
            </div>
          ))}
          {Object.entries(fieldErrors).filter(([k]) => k.startsWith('lineItems')).slice(0, 1).map(([k, v]) => <p key={k} className="text-sm font-semibold text-failed-fg">{v}</p>)}
          <div className="flex items-center justify-between">
            <button type="button" onClick={() => setItems((xs) => [...xs, { description: '', amount: '' }])} className={ui.addBtn}>+ Add item</button>
            <p className="text-sm text-muted" aria-live="polite">Each invoice: <strong className="text-ink">{kes(total)}</strong></p>
          </div>
        </section>

        <section className="space-y-4" aria-labelledby={`${id}-s`}>
          <h3 id={`${id}-s`} className={ui.section}>Schedule</h3>
          <div className="flex flex-wrap items-end gap-2">
            <div><label htmlFor={`${id}-ev`} className={ui.label}>Repeat every</label>
              <input id={`${id}-ev`} type="number" min="1" max="365" inputMode="numeric" value={f.every} onChange={set('every')} className={`${ui.input} w-24 text-center`} /></div>
            <div className="flex-1 min-w-[140px]"><label htmlFor={`${id}-u`} className="sr-only">Unit</label>
              <select id={`${id}-u`} value={f.unit} onChange={set('unit')} className={ui.input}>
                <option value="month">month(s)</option><option value="week">week(s)</option><option value="day">day(s)</option>
              </select></div>
          </div>
          {fe('interval')}
          <div className="grid gap-4 sm:grid-cols-2">
            <div><label htmlFor={`${id}-sd`} className={ui.label}>First invoice on</label>
              <input id={`${id}-sd`} type="date" min={todayYmd()} value={f.startDate} onChange={set('startDate')} aria-describedby={desc('startDate')} className={ui.input} />{fe('startDate')}</div>
            <div><label htmlFor={`${id}-ed`} className={ui.label}>Stop after <span className="font-normal text-muted">(optional)</span></label>
              <input id={`${id}-ed`} type="date" value={f.endDate} onChange={set('endDate')} aria-describedby={desc('endDate')} className={ui.input} />{fe('endDate')}</div>
          </div>
          <div><label htmlFor={`${id}-dd`} className={ui.label}>Due after (days)</label>
            <input id={`${id}-dd`} type="number" min="0" max="90" inputMode="numeric" value={f.dueInDays} onChange={set('dueInDays')} className={`${ui.input} w-24 text-center`} />{fe('dueInDays')}</div>
          <fieldset><legend className={ui.label}>Send each invoice</legend>
            <div className="flex flex-wrap gap-4">
              <label className="flex min-h-11 items-center gap-2 text-[15px]"><input type="checkbox" checked={f.email} onChange={set('email')} className="h-5 w-5 accent-forest" />By email</label>
              <label className="flex min-h-11 items-center gap-2 text-[15px]"><input type="checkbox" checked={f.sms} onChange={set('sms')} className="h-5 w-5 accent-forest" />By SMS</label>
            </div></fieldset>
          <div><label htmlFor={`${id}-nm`} className={ui.label}>Schedule name <span className="font-normal text-muted">(optional)</span></label>
            <input id={`${id}-nm`} value={f.name} onChange={set('name')} placeholder="Jane – monthly tuition" className={ui.input} /></div>
        </section>
      </div>
    </Modal>
  );
}
