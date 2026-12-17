'use client';
import { useId, useState } from 'react';
import Modal, { ui, Spinner } from '../Modal';
import { apiFetch } from '@/lib/api';
import { FormAlert } from '../auth/FormBits';
import { todayYmd } from '../format';

export const RECURRENCE = [
  { key: 'none', label: 'One-off' },
  { key: 'weekly', label: 'Weekly' },
  { key: 'monthly', label: 'Monthly' },
  { key: 'termly', label: 'Every term' },
  { key: 'yearly', label: 'Yearly' },
];

const centsToInput = (c) => (c == null ? '' : (c % 100 ? (c / 100).toFixed(2) : String(c / 100)));

// Add or edit an expense. `expense` = the one being edited (or null to add).
export default function ExpenseFormModal({ user, expense, categories, onClose, onSaved }) {
  const ids = useId();
  const editing = !!expense;
  const [form, setForm] = useState(() => ({
    amount: centsToInput(expense?.amountCents),
    category: expense?.category || '',
    spentOn: expense?.spentOn || todayYmd(),
    recurrence: expense?.recurrence || 'none',
    recursUntil: expense?.recursUntil || '',
    note: expense?.note || '',
  }));
  const [errors, setErrors] = useState({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // A one-off expense has no end date: clear it when switching to one-off.
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value, ...(k === 'recurrence' && e.target.value === 'none' ? { recursUntil: '' } : {}) }));

  async function save(e) {
    e?.preventDefault();
    setBusy(true); setError(''); setErrors({});
    try {
      const body = { ...form, recursUntil: form.recurrence === 'none' ? null : (form.recursUntil || null) };
      const r = editing
        ? await apiFetch(user, `/api/expenses/${expense.id}`, { method: 'PUT', body })
        : await apiFetch(user, '/api/expenses', { method: 'POST', body });
      onSaved?.(r.expense, editing);
    } catch (err) {
      setErrors(err.fieldErrors || {});
      setError(err.message);
    } finally { setBusy(false); }
  }

  const field = (k) => (errors[k] ? { 'aria-invalid': true, 'aria-describedby': `${ids}-${k}-err` } : {});
  const err = (k) => (errors[k] ? <p id={`${ids}-${k}-err`} className="mt-1.5 text-sm font-medium text-failed-fg">{errors[k]}</p> : null);

  return (
    <Modal titleId={`${ids}-title`} eyebrow="Expenses" title={editing ? 'Edit expense' : 'Add an expense'}
      subtitle="Amounts in KES. Recurring expenses repeat automatically in your totals and projections."
      onClose={onClose} busy={busy} alert={error ? <FormAlert>{error}</FormAlert> : null}
      footer={<>
        <button type="button" onClick={onClose} disabled={busy} className={ui.secondary}>Cancel</button>
        <button type="submit" form={`${ids}-form`} disabled={busy} aria-busy={busy || undefined} className={ui.primary}>
          {busy ? <><Spinner />Saving…</> : editing ? 'Save changes' : 'Add expense'}
        </button>
      </>}>
      <form id={`${ids}-form`} onSubmit={save} className="space-y-5" noValidate>
        <div className="grid gap-5 sm:grid-cols-2">
          <div>
            <label htmlFor={`${ids}-amount`} className={ui.label}>Amount (KES)</label>
            <input id={`${ids}-amount`} data-autofocus inputMode="decimal" className={ui.input} placeholder="12500"
              value={form.amount} onChange={set('amount')} {...field('amount')} />
            {err('amount')}
          </div>
          <div>
            <label htmlFor={`${ids}-date`} className={ui.label}>{form.recurrence === 'none' ? 'Date' : 'First date'}</label>
            <input id={`${ids}-date`} type="date" className={ui.input} value={form.spentOn} onChange={set('spentOn')} {...field('spentOn')} />
            {err('spentOn')}
          </div>
        </div>
        <div>
          <label htmlFor={`${ids}-cat`} className={ui.label}>Category</label>
          <input id={`${ids}-cat`} list={`${ids}-cats`} className={ui.input} placeholder="Choose or type a category" maxLength={60}
            value={form.category} onChange={set('category')} {...field('category')} />
          <datalist id={`${ids}-cats`}>{categories.map((c) => <option key={c} value={c} />)}</datalist>
          {err('category')}
        </div>
        <fieldset>
          <legend className={ui.label}>Repeats</legend>
          <div className="flex flex-wrap gap-2">
            {RECURRENCE.map((r) => (
              <label key={r.key} className={`min-h-11 inline-flex items-center px-4 rounded-[12px] border-[1.5px] text-sm font-bold cursor-pointer transition-colors ${
                form.recurrence === r.key ? 'border-forest bg-forest text-lime' : 'border-field text-ink hover:border-forest'}`}>
                <input type="radio" name={`${ids}-rec`} value={r.key} checked={form.recurrence === r.key} onChange={set('recurrence')} className="sr-only" />
                {r.label}
              </label>
            ))}
          </div>
          {form.recurrence === 'termly' && <p className="mt-2 text-sm text-muted">Repeats on each school term’s start date (set terms in Settings → School Terms; without them, every 4 months).</p>}
          {err('recurrence')}
        </fieldset>
        {form.recurrence !== 'none' && (
          <div>
            <label htmlFor={`${ids}-until`} className={ui.label}>Ends on <span className="font-normal text-muted">(optional)</span></label>
            <input id={`${ids}-until`} type="date" className={ui.input} value={form.recursUntil} min={form.spentOn} onChange={set('recursUntil')} {...field('recursUntil')} />
            {err('recursUntil')}
          </div>
        )}
        <div>
          <label htmlFor={`${ids}-note`} className={ui.label}>Note <span className="font-normal text-muted">(optional)</span></label>
          <textarea id={`${ids}-note`} rows={2} maxLength={500} className={`${ui.input} h-auto py-3`} value={form.note} onChange={set('note')} {...field('note')} />
          {err('note')}
        </div>
      </form>
    </Modal>
  );
}
