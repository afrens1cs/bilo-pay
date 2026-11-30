'use client';
import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { AlertIcon, CheckIcon, PlusIcon, XIcon } from '../Icons';

const newRule = (n) => ({ id: `r_${Date.now()}`, name: `Reminder ${n}`, enabled: true, when: 'after', days: 3, channels: { email: true, sms: false } });

function describe(r) {
  if (r.when === 'on') return 'On the due date';
  return `${r.days} day${Number(r.days) === 1 ? '' : 's'} ${r.when === 'before' ? 'before' : 'after'} the due date`;
}

// Reminder schedule: when each reminder goes out and by which channels.
// Saved through the backend (validated + audited).
export default function ReminderRules({ user }) {
  const [rules, setRules] = useState(null);
  const [recommended, setRecommended] = useState([]);
  const [sms, setSms] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState(null);

  useEffect(() => {
    apiFetch(user, '/api/business/reminders')
      .then((d) => { setRules(d.rules); setRecommended(d.recommended); setSms(d.sms); })
      .catch((e) => setLoadError(e.message));
  }, [user]);

  const update = (id, patch) => setRules((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const setChannel = (id, ch, on) => setRules((rs) => rs.map((r) => (r.id === id ? { ...r, channels: { ...r.channels, [ch]: on } } : r)));

  async function save() {
    setSaving(true); setMsg(null);
    try {
      const d = await apiFetch(user, '/api/business/reminders', { method: 'PUT', body: { rules } });
      setRules(d.rules);
      setMsg({ ok: true, text: 'Reminder settings saved' });
    } catch (e) { setMsg({ ok: false, text: e.message }); }
    finally { setSaving(false); }
  }

  const field = 'h-11 rounded-[12px] border border-line bg-card px-3 text-sm text-ink outline-none focus:border-forest focus:ring-[3px] focus:ring-lime';

  return (
    <div className="rounded-[24px] border border-line bg-card p-6 sm:p-7">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-2xl font-extrabold text-ink">Reminder Settings</h2>
          <p className="mt-0.5 text-sm text-muted">Automatic reminders for unpaid invoices with a due date. Each one is sent once per invoice.</p>
        </div>
        {rules && rules.length < 10 && (
          <button type="button" onClick={() => setRules((rs) => [...rs, newRule(rs.length + 1)])} className="inline-flex min-h-11 items-center gap-1 rounded-[12px] px-3 text-sm font-bold text-forest hover:bg-cream">
            <PlusIcon className="h-4 w-4" />Add reminder
          </button>
        )}
      </div>

      {sms && (
        <p className={`mb-4 flex items-start gap-2 rounded-[14px] px-4 py-3 text-sm ${sms.live ? 'bg-tint text-ink' : 'bg-pending-bg/60 text-pending-fg'}`}>
          <AlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
          {sms.live
            ? <>SMS this month: <strong className="mx-1">{sms.used}</strong> of {sms.cap || 'unlimited'}. Customers can turn reminders off from the link in each email.</>
            : <>SMS isn’t switched on for BiloPay yet, so SMS reminders are recorded but not delivered. Email reminders work now.</>}
        </p>
      )}

      {loadError ? (
        <p role="alert" className="rounded-[14px] bg-failed-bg/60 px-4 py-3 text-sm text-failed-fg">{loadError}</p>
      ) : rules === null ? (
        <p role="status" className="py-6 text-sm text-muted">Loading…</p>
      ) : rules.length === 0 ? (
        <div className="rounded-[20px] border-2 border-dashed border-line py-10 text-center">
          <p className="text-sm font-medium text-muted">No reminders set up</p>
          <button type="button" onClick={() => setRules(recommended.map((r) => ({ ...r })))} className="mt-3 inline-flex min-h-11 items-center rounded-[14px] bg-forest px-4 text-sm font-bold text-lime">
            Use the recommended schedule
          </button>
          <p className="mt-2 text-xs text-muted">3 days before, on the due date, then 3 and 7 days late.</p>
        </div>
      ) : (
        <ul className="space-y-3">
          {rules.map((r, i) => (
            <li key={r.id} className={`rounded-[20px] border p-4 ${r.enabled ? 'border-line' : 'border-rule bg-tint'}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-semibold text-ink">{describe(r)}</p>
                <div className="flex items-center gap-1">
                  <label className="flex min-h-11 items-center gap-2 px-2 text-sm text-ink">
                    <input type="checkbox" role="switch" checked={r.enabled} onChange={(e) => update(r.id, { enabled: e.target.checked })} className="h-5 w-5 accent-forest" />
                    {r.enabled ? 'On' : 'Off'}
                  </label>
                  <button type="button" onClick={() => setRules((rs) => rs.filter((x) => x.id !== r.id))} aria-label={`Delete reminder ${i + 1}`}
                    className="flex h-11 w-11 items-center justify-center rounded-[12px] text-muted hover:bg-failed-bg/60 hover:text-failed-fg"><XIcon className="h-4 w-4" /></button>
                </div>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {r.when !== 'on' && (
                  <>
                    <label htmlFor={`days-${r.id}`} className="sr-only">Days</label>
                    <input id={`days-${r.id}`} type="number" min="1" max="90" inputMode="numeric" value={r.days}
                      onChange={(e) => update(r.id, { days: Math.min(90, Math.max(1, parseInt(e.target.value, 10) || 1)) })} className={`${field} w-20 text-center`} />
                    <span className="text-sm text-muted">days</span>
                  </>
                )}
                <label htmlFor={`when-${r.id}`} className="sr-only">When</label>
                <select id={`when-${r.id}`} value={r.when} onChange={(e) => update(r.id, { when: e.target.value, days: e.target.value === 'on' ? 0 : Math.max(1, r.days || 3) })} className={field}>
                  <option value="before">before the due date</option>
                  <option value="on">on the due date</option>
                  <option value="after">after the due date</option>
                </select>
                <span className="text-sm text-muted">by</span>
                <label className="flex min-h-11 items-center gap-2 text-sm text-ink"><input type="checkbox" checked={!!r.channels?.email} onChange={(e) => setChannel(r.id, 'email', e.target.checked)} className="h-5 w-5 accent-forest" />Email</label>
                <label className="flex min-h-11 items-center gap-2 text-sm text-ink"><input type="checkbox" checked={!!r.channels?.sms} onChange={(e) => setChannel(r.id, 'sms', e.target.checked)} className="h-5 w-5 accent-forest" />SMS</label>
              </div>
              {!r.channels?.email && !r.channels?.sms && <p className="mt-1 flex items-center gap-1 text-sm font-semibold text-failed-fg"><AlertIcon className="h-4 w-4" />Pick email, SMS or both</p>}
            </li>
          ))}
        </ul>
      )}

      {rules && (
        <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-rule pt-5">
          <button type="button" onClick={save} disabled={saving} className="min-h-12 rounded-[14px] bg-forest px-5 text-sm font-bold text-lime hover:bg-forest-2 disabled:opacity-60">
            {saving ? 'Saving…' : 'Save settings'}
          </button>
          {msg && (
            <span role="status" className={`inline-flex items-center gap-1.5 text-sm font-semibold ${msg.ok ? 'text-forest' : 'text-failed-fg'}`}>
              {msg.ok ? <CheckIcon className="h-4 w-4" /> : <AlertIcon className="h-4 w-4" />}{msg.text}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
