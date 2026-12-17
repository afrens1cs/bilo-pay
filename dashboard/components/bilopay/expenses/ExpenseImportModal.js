'use client';
import { useId, useState } from 'react';
import Modal, { ui, Spinner } from '../Modal';
import { apiFetch } from '@/lib/api';
import { FormAlert } from '../auth/FormBits';
import { AlertIcon, CheckIcon, UploadIcon } from '../Icons';
import { fmtCents } from '../overview/shared';

const MAX_BYTES = 250 * 1024;
const TEMPLATE = 'date,amount,category,recurrence,until,note\n2026-12-01,85000,Salaries,monthly,,Teaching staff\n2026-12-05,12500,Utilities,one-off,,Electricity\n';
const newImportId = () => (globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '');
const REC = { none: 'One-off', weekly: 'Weekly', monthly: 'Monthly', termly: 'Every term', yearly: 'Yearly' };

// Upload → preview (row errors, nothing saved) → confirm → save. Re-sending
// the same upload never creates a row twice (import id per upload).
export default function ExpenseImportModal({ user, onClose, onDone }) {
  const fileId = useId();
  const [csv, setCsv] = useState(null);
  const [fileName, setFileName] = useState('');
  const [importId, setImportId] = useState(null);
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);

  async function pick(e) {
    const f = e.target.files?.[0];
    setError(''); setPreview(null); setResult(null);
    if (!f) return;
    if (f.size > MAX_BYTES) { setError(`That file is ${Math.ceil(f.size / 1024)} KB. The limit is 250 KB (about 1,000 rows).`); return; }
    const text = await f.text();
    setCsv(text); setFileName(f.name); setImportId(newImportId());
    setBusy(true);
    try { setPreview(await apiFetch(user, '/api/expenses/import/preview', { method: 'POST', body: { csv: text } })); }
    catch (err) { setError(err.message); } finally { setBusy(false); }
  }

  async function commit() {
    setBusy(true); setError('');
    try {
      const r = await apiFetch(user, '/api/expenses/import/commit', { method: 'POST', body: { csv, importId } });
      setResult(r); onDone?.(r);
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }

  const bad = preview?.rows.filter((r) => r.errors) || [];
  const good = preview?.rows.filter((r) => r.expense) || [];
  return (
    <Modal titleId="exp-csv-title" eyebrow="Expenses" title="Import expenses from CSV"
      subtitle="Check the preview first. Nothing is saved until you confirm." onClose={onClose} busy={busy}
      alert={error ? <FormAlert>{error}</FormAlert> : null}
      footer={result ? <button type="button" onClick={onClose} className={ui.primary}>Done</button> : (<>
        <button type="button" onClick={onClose} disabled={busy} className={ui.secondary}>Cancel</button>
        <button type="button" onClick={commit} disabled={busy || !preview?.valid} aria-busy={busy || undefined} className={`${ui.primary} disabled:opacity-50`}>
          {busy && preview ? <><Spinner />Saving…</> : preview?.valid ? `Import ${preview.valid} expense${preview.valid === 1 ? '' : 's'}` : 'Import expenses'}
        </button>
      </>)}>
      {result ? (
        <div role="status" className="space-y-3">
          <p className="flex items-center gap-2 text-lg font-bold text-success-fg"><CheckIcon className="h-5 w-5" />{result.created} expense{result.created === 1 ? '' : 's'} imported</p>
          {result.skipped > 0 && <p className="text-sm text-muted">{result.skipped} were already saved by an earlier run of this upload and were skipped.</p>}
          {result.invalid > 0 && <p className="text-sm text-muted">{result.invalid} row{result.invalid === 1 ? '' : 's'} with errors were not imported.</p>}
        </div>
      ) : (
        <div className="space-y-6">
          <div>
            <label htmlFor={fileId} className={ui.label}>CSV file</label>
            <label htmlFor={fileId} className="flex min-h-[88px] cursor-pointer flex-col items-center justify-center gap-1 rounded-[18px] border-2 border-dashed border-field bg-tint px-4 py-4 text-center hover:border-forest">
              <UploadIcon className="h-6 w-6 text-forest" />
              <span className="text-sm font-bold text-ink">{fileName || 'Choose a .csv file'}</span>
              <span className="text-xs text-muted">Up to 1,000 rows, 250 KB</span>
            </label>
            <input id={fileId} type="file" accept=".csv,text/csv" onChange={pick} className="sr-only" />
            <p className="mt-2 text-sm text-muted">
              Columns: <span className="font-mono text-xs">date, amount, category</span> (required), <span className="font-mono text-xs">recurrence, until, note</span>.
              Dates as 2026-12-01 or 01/12/2026. Recurrence: one-off, weekly, monthly, termly or yearly.{' '}
              <a href={`data:text/csv;charset=utf-8,${encodeURIComponent(TEMPLATE)}`} download="bilopay-expenses-template.csv" className="font-bold text-forest underline">Download a template</a>
            </p>
          </div>
          {busy && !preview && <p role="status" className="flex items-center gap-2 text-sm text-muted"><Spinner />Checking your file…</p>}
          {preview && (
            <div className="space-y-4" aria-live="polite">
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="rounded-[14px] bg-success-bg/60 p-3"><p className="text-xl font-extrabold text-success-fg">{preview.valid}</p><p className="text-xs font-bold text-success-fg">Ready</p></div>
                <div className={`rounded-[14px] p-3 ${preview.invalid ? 'bg-failed-bg/60' : 'bg-cream'}`}><p className={`text-xl font-extrabold ${preview.invalid ? 'text-failed-fg' : 'text-muted'}`}>{preview.invalid}</p><p className={`text-xs font-bold ${preview.invalid ? 'text-failed-fg' : 'text-muted'}`}>With errors</p></div>
                <div className="rounded-[14px] bg-cream p-3"><p className="text-lg font-extrabold text-ink">{fmtCents(preview.totalCents)}</p><p className="text-xs font-bold text-muted">Total</p></div>
              </div>
              {bad.length > 0 && (
                <div className="rounded-[14px] border border-failed-bg bg-failed-bg/30 p-4">
                  <p className="mb-2 flex items-center gap-1.5 text-sm font-bold text-failed-fg"><AlertIcon className="h-4 w-4" />These rows won’t be imported</p>
                  <ul className="space-y-1 text-sm text-ink">
                    {bad.slice(0, 30).map((r) => <li key={r.row}><span className="font-bold">Row {r.row}</span>: {r.errors.join('; ')}</li>)}
                    {bad.length > 30 && <li className="text-muted">and {bad.length - 30} more</li>}
                  </ul>
                </div>
              )}
              {good.length > 0 && (
                <div className="overflow-x-auto rounded-[14px] border border-line">
                  <table className="w-full min-w-[460px] text-sm">
                    <caption className="sr-only">Expenses that will be imported</caption>
                    <thead><tr className="bg-tint text-left text-xs uppercase tracking-[0.12em] text-muted">
                      <th className="px-3 py-2">Row</th><th className="px-3 py-2">Date</th><th className="px-3 py-2">Category</th><th className="px-3 py-2">Repeats</th><th className="px-3 py-2 text-right">Amount</th>
                    </tr></thead>
                    <tbody>
                      {good.slice(0, 50).map((r) => (
                        <tr key={r.row} className="border-t border-rule">
                          <td className="px-3 py-2 text-muted">{r.row}</td>
                          <td className="px-3 py-2 text-ink whitespace-nowrap">{r.expense.spentOn}</td>
                          <td className="px-3 py-2 font-semibold text-ink">{r.expense.category}</td>
                          <td className="px-3 py-2 text-muted">{REC[r.expense.recurrence]}</td>
                          <td className="px-3 py-2 text-right font-bold text-ink whitespace-nowrap">{fmtCents(r.expense.amountCents)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {good.length > 50 && <p className="border-t border-rule px-3 py-2 text-xs text-muted">and {good.length - 50} more</p>}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
