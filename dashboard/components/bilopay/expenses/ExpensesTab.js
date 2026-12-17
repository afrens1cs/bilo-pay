'use client';
import { useCallback, useEffect, useId, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { ui, Spinner } from '../Modal';
import { FormAlert } from '../auth/FormBits';
import { PlusIcon, UploadIcon, RepeatIcon } from '../Icons';
import { FiEdit2, FiTrash2 } from 'react-icons/fi';
import { todayYmd, fmtDate } from '../format';
import { fmtCents } from '../overview/shared';
import ExpenseFormModal, { RECURRENCE } from './ExpenseFormModal';
import ExpenseImportModal from './ExpenseImportModal';

const REC = Object.fromEntries(RECURRENCE.map((r) => [r.key, r.label]));
const PAGE = 50;

function monthBounds(ym) {
  const [y, m] = ym.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${ym}-01`, to: `${ym}-${String(last).padStart(2, '0')}` };
}
const monthName = (ym) => new Date(`${ym}-15T12:00:00+03:00`).toLocaleDateString('en-KE', { month: 'long', year: 'numeric', timeZone: 'Africa/Nairobi' });

// Expenses: a month at a time (recurring ones shown in every month they apply),
// with totals worked out on the server. Add, edit, delete and CSV import.
export default function ExpensesTab({ user, showToast, onOpenTerms }) {
  const ids = useId();
  const [month, setMonth] = useState(() => todayYmd().slice(0, 7));
  const [category, setCategory] = useState('');
  const [categories, setCategories] = useState([]);
  const [limit, setLimit] = useState(PAGE);
  // `key` = the request the stored result answers; loading until it matches.
  const [result, setResult] = useState({ key: null, data: null, error: '' });
  const [modal, setModal] = useState(null); // { kind: 'form', expense } | { kind: 'import' }
  const [deleting, setDeleting] = useState(null);
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((n) => n + 1), []);

  useEffect(() => {
    apiFetch(user, '/api/expenses/categories').then((d) => setCategories(d.categories)).catch(() => {});
  }, [user, version]);

  const key = `${month}|${category}|${limit}|${version}`;
  useEffect(() => {
    let alive = true;
    const { from, to } = monthBounds(month);
    const q = new URLSearchParams({ from, to, limit: String(limit), ...(category ? { category } : {}) });
    apiFetch(user, `/api/expenses?${q}`)
      .then((d) => { if (alive) setResult({ key, data: d, error: '' }); })
      .catch((e) => { if (alive) setResult((r) => ({ key, data: r.data, error: e.message })); });
    return () => { alive = false; };
  }, [user, month, category, limit, key]);
  const { data, error } = result;
  const loading = result.key !== key;

  async function remove(e) {
    if (!window.confirm(`Delete this ${fmtCents(e.amountCents)} ${e.category} expense${e.recurrence !== 'none' ? ' (all its repeats)' : ''}?`)) return;
    setDeleting(e.id);
    try {
      await apiFetch(user, `/api/expenses/${e.id}`, { method: 'DELETE' });
      showToast?.('Expense deleted');
      reload();
    } catch (err) { showToast?.(err.message, 'error'); } finally { setDeleting(null); }
  }

  const s = data?.summary;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor={`${ids}-m`} className={ui.label}>Month</label>
            <input id={`${ids}-m`} type="month" value={month} onChange={(e) => { if (e.target.value) { setMonth(e.target.value); setLimit(PAGE); } }} className={`${ui.input} w-[190px]`} />
          </div>
          <div>
            <label htmlFor={`${ids}-c`} className={ui.label}>Category</label>
            <select id={`${ids}-c`} value={category} onChange={(e) => { setCategory(e.target.value); setLimit(PAGE); }} className={`${ui.input} w-[210px]`}>
              <option value="">All categories</option>
              {categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
        </div>
        <div className="flex flex-wrap gap-3">
          <button type="button" onClick={() => setModal({ kind: 'import' })}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-[14px] border-[1.5px] border-field bg-card px-4 text-sm font-bold text-ink hover:border-forest">
            <UploadIcon className="h-4 w-4" />Import CSV
          </button>
          <button type="button" onClick={() => setModal({ kind: 'form', expense: null })}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-[14px] bg-forest px-4 text-sm font-bold text-lime hover:bg-forest-2">
            <PlusIcon className="h-4 w-4" />Add expense
          </button>
        </div>
      </div>

      {error && <FormAlert>{error}</FormAlert>}

      {s && (
        <section aria-label={`Spending in ${monthName(month)}`} className="grid gap-4 sm:grid-cols-3">
          <div className="rounded-[24px] bg-forest text-white p-6">
            <p className="text-xs font-bold uppercase tracking-[0.14em] text-white/80">Spent in {monthName(month)}</p>
            <p className="mt-3 font-display font-extrabold text-[32px] leading-none text-lime">{fmtCents(s.totalCents)}</p>
            <p className="mt-2 text-xs text-white/70">{fmtDate(s.from)} – {fmtDate(s.to)}{category ? ` · ${category}` : ''}</p>
          </div>
          <div className="rounded-[24px] bg-card border border-line p-6">
            <p className="text-xs font-bold uppercase tracking-[0.14em] text-muted">Recurring</p>
            <p className="mt-3 font-display font-extrabold text-2xl text-ink">{fmtCents(s.recurringCents)}</p>
            <p className="mt-1 text-sm text-muted">One-off: <span className="font-bold text-ink">{fmtCents(s.oneOffCents)}</span></p>
          </div>
          <div className="rounded-[24px] bg-card border border-line p-6">
            <p className="text-xs font-bold uppercase tracking-[0.14em] text-muted">By category</p>
            {s.byCategory.length ? (
              <ul className="mt-3 space-y-1.5">
                {s.byCategory.slice(0, 4).map((c) => (
                  <li key={c.name} className="flex justify-between gap-3 text-sm"><span className="truncate text-ink">{c.name}</span><span className="font-bold text-ink tabular-nums">{fmtCents(c.cents)}</span></li>
                ))}
              </ul>
            ) : <p className="mt-3 text-sm text-muted">Nothing this month</p>}
          </div>
        </section>
      )}

      <section aria-labelledby={`${ids}-list`} className="rounded-[24px] bg-card border border-line overflow-hidden" aria-busy={loading}>
        <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4 border-b border-rule">
          <h2 id={`${ids}-list`} className="font-display font-extrabold text-xl text-ink">Expenses · {monthName(month)}</h2>
          {loading && <span className="flex items-center gap-2 text-sm text-muted"><Spinner />Loading</span>}
        </div>
        {data && data.expenses.length === 0 ? (
          <div className="px-6 py-10 text-center">
            <p className="font-bold text-ink">No expenses in {monthName(month)}</p>
            <p className="mt-1 text-sm text-muted">Add salaries, rent, utilities and other costs to see your surplus and projections on the Overview.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead><tr className="bg-tint text-left text-xs uppercase tracking-[0.12em] text-muted">
                <th scope="col" className="px-6 py-3">Date</th><th scope="col" className="px-3 py-3">Category</th><th scope="col" className="px-3 py-3">Repeats</th>
                <th scope="col" className="px-3 py-3">Note</th><th scope="col" className="px-3 py-3 text-right">Amount</th><th scope="col" className="px-6 py-3"><span className="sr-only">Actions</span></th>
              </tr></thead>
              <tbody>
                {(data?.expenses || []).map((e) => (
                  <tr key={e.id} className="border-t border-rule">
                    <td className="px-6 py-3 whitespace-nowrap text-ink">{fmtDate(e.spentOn)}</td>
                    <td className="px-3 py-3 font-semibold text-ink">{e.category}</td>
                    <td className="px-3 py-3 text-muted whitespace-nowrap">
                      {e.recurrence === 'none' ? 'One-off' : (
                        <span className="inline-flex items-center gap-1"><RepeatIcon className="h-3.5 w-3.5" />{REC[e.recurrence]}{e.recursUntil ? ` until ${fmtDate(e.recursUntil)}` : ''}</span>
                      )}
                    </td>
                    <td className="px-3 py-3 text-muted max-w-[260px] truncate" title={e.note || ''}>{e.note || '—'}</td>
                    <td className="px-3 py-3 text-right font-bold text-ink whitespace-nowrap tabular-nums">{fmtCents(e.amountCents)}</td>
                    <td className="px-6 py-2 text-right whitespace-nowrap">
                      <button type="button" onClick={() => setModal({ kind: 'form', expense: e })} aria-label={`Edit ${e.category} expense of ${fmtCents(e.amountCents)}`}
                        className="inline-flex h-10 w-10 items-center justify-center rounded-[12px] text-muted hover:bg-cream hover:text-ink"><FiEdit2 aria-hidden="true" /></button>
                      <button type="button" onClick={() => remove(e)} disabled={deleting === e.id} aria-label={`Delete ${e.category} expense of ${fmtCents(e.amountCents)}`}
                        className="inline-flex h-10 w-10 items-center justify-center rounded-[12px] text-muted hover:bg-failed-bg/60 hover:text-failed-fg disabled:opacity-50"><FiTrash2 aria-hidden="true" /></button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data && data.total > data.expenses.length && (
          <div className="border-t border-rule px-6 py-4">
            <button type="button" onClick={() => setLimit((n) => n + PAGE)} className={`${ui.secondary} flex-none`}>Show more ({data.total - data.expenses.length} left)</button>
          </div>
        )}
      </section>

      <p className="text-sm text-muted">
        Recurring expenses appear in every month they apply. “Every term” expenses follow your school terms.{' '}
        {onOpenTerms && <button type="button" onClick={onOpenTerms} className="font-bold text-forest underline">Set school terms</button>}
      </p>

      {modal?.kind === 'form' && (
        <ExpenseFormModal user={user} expense={modal.expense} categories={categories} onClose={() => setModal(null)}
          onSaved={(_, editing) => { setModal(null); showToast?.(editing ? 'Expense updated' : 'Expense added'); reload(); }} />
      )}
      {modal?.kind === 'import' && (
        <ExpenseImportModal user={user} onClose={() => setModal(null)} onDone={(r) => { showToast?.(`${r.created} expense${r.created === 1 ? '' : 's'} imported`); reload(); }} />
      )}
    </div>
  );
}
