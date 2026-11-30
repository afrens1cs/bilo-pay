'use client';
import { useId, useState } from 'react';
import Modal, { ui, Spinner } from '../Modal';
import { apiFetch } from '@/lib/api';
import { FormAlert } from '../auth/FormBits';
import { AlertIcon, CheckIcon, UploadIcon } from '../Icons';
import { kes } from '../format';

const MAX_BYTES = 250 * 1024;
const TEMPLATE = [
  'name,email,phone,for,description,amount,due_date,invoice',
  'Jane Mwangi,jane@example.com,0712345678,Term 1,Tuition,12000,2026-12-15,A1',
  'Jane Mwangi,jane@example.com,0712345678,Term 1,Bus,3500,2026-12-15,A1',
  'Peter Otieno,,0722000111,Term 1,Tuition,12000,2026-12-15,',
].join('\n');

const newImportId = () => (globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '');

// Upload → preview (row-level errors, nothing created) → confirm → create.
export default function CsvImportModal({ user, onClose, onDone }) {
  const fileId = useId();
  const [csv, setCsv] = useState(null);
  const [fileName, setFileName] = useState('');
  const [importId, setImportId] = useState(null);
  const [preview, setPreview] = useState(null);
  const [send, setSend] = useState({ email: true, sms: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);

  async function pick(e) {
    const f = e.target.files?.[0];
    setError(''); setPreview(null); setResult(null);
    if (!f) return;
    if (f.size > MAX_BYTES) { setError(`That file is ${Math.ceil(f.size / 1024)} KB. The limit is 250 KB (about 500 rows). Split it into smaller files.`); return; }
    const text = await f.text();
    setCsv(text); setFileName(f.name); setImportId(newImportId());
    setBusy(true);
    try {
      setPreview(await apiFetch(user, '/api/invoices/import/preview', { method: 'POST', body: { csv: text } }));
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  async function commit() {
    setBusy(true); setError('');
    try {
      const r = await apiFetch(user, '/api/invoices/import/commit', { method: 'POST', body: { csv, importId, send } });
      setResult(r);
      onDone?.(r);
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  const templateHref = `data:text/csv;charset=utf-8,${encodeURIComponent(TEMPLATE)}`;
  const withErrors = preview?.invoices.filter((i) => i.errors.length) || [];

  return (
    <Modal titleId="csv-title" eyebrow="Bulk invoices" title="Import invoices from CSV"
      subtitle="Check the preview first. Nothing is created until you confirm." onClose={onClose} busy={busy}
      alert={error ? <FormAlert>{error}</FormAlert> : null}
      footer={result ? (
        <button type="button" onClick={onClose} className={ui.primary}>Done</button>
      ) : (<>
        <button type="button" onClick={onClose} disabled={busy} className={ui.secondary}>Cancel</button>
        <button type="button" onClick={commit} disabled={busy || !preview?.valid} aria-busy={busy || undefined} className={`${ui.primary} disabled:opacity-50`}>
          {busy && preview ? <><Spinner />Creating…</> : preview?.valid ? `Create ${preview.valid} invoice${preview.valid === 1 ? '' : 's'}` : 'Create invoices'}
        </button>
      </>)}>
      {result ? (
        <div role="status" className="space-y-3">
          <p className="flex items-center gap-2 text-lg font-bold text-success-fg"><CheckIcon className="h-5 w-5" />{result.created} invoice{result.created === 1 ? '' : 's'} created</p>
          {result.skipped > 0 && <p className="text-sm text-muted">{result.skipped} were already created by an earlier run of this import and were skipped.</p>}
          {result.invalid > 0 && <p className="text-sm text-muted">{result.invalid} row{result.invalid === 1 ? '' : 's'} with errors were not imported. Fix them and upload those rows again.</p>}
          {(send.email || send.sms) && <p className="text-sm text-muted">They’re being sent now by {[send.email && 'email', send.sms && 'SMS'].filter(Boolean).join(' and ')}.</p>}
        </div>
      ) : (
        <div className="space-y-6">
          <div>
            <label htmlFor={fileId} className={ui.label}>CSV file</label>
            <label htmlFor={fileId} className="flex min-h-[88px] cursor-pointer flex-col items-center justify-center gap-1 rounded-[18px] border-2 border-dashed border-field bg-tint px-4 py-4 text-center hover:border-forest">
              <UploadIcon className="h-6 w-6 text-forest" />
              <span className="text-sm font-bold text-ink">{fileName || 'Choose a .csv file'}</span>
              <span className="text-xs text-muted">Up to 500 rows, 250 KB</span>
            </label>
            <input id={fileId} type="file" accept=".csv,text/csv" onChange={pick} className="sr-only" />
            <p className="mt-2 text-sm text-muted">
              Columns: <span className="font-mono text-xs">name, email, phone, for, description, amount, due_date</span>. Rows with the same <span className="font-mono text-xs">invoice</span> value become one invoice.{' '}
              <a href={templateHref} download="bilopay-invoices-template.csv" className="font-bold text-forest underline">Download a template</a>
            </p>
          </div>

          {busy && !preview && <p role="status" className="flex items-center gap-2 text-sm text-muted"><Spinner />Checking your file…</p>}

          {preview && (
            <div className="space-y-4" aria-live="polite">
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="rounded-[14px] bg-success-bg/60 p-3"><p className="text-xl font-extrabold text-success-fg">{preview.valid}</p><p className="text-xs font-bold text-success-fg">Ready</p></div>
                <div className={`rounded-[14px] p-3 ${preview.invalid ? 'bg-failed-bg/60' : 'bg-cream'}`}><p className={`text-xl font-extrabold ${preview.invalid ? 'text-failed-fg' : 'text-muted'}`}>{preview.invalid}</p><p className={`text-xs font-bold ${preview.invalid ? 'text-failed-fg' : 'text-muted'}`}>With errors</p></div>
                <div className="rounded-[14px] bg-cream p-3"><p className="text-xl font-extrabold text-ink">{kes(preview.totalAmount)}</p><p className="text-xs font-bold text-muted">Total</p></div>
              </div>

              {withErrors.length > 0 && (
                <div className="rounded-[14px] border border-failed-bg bg-failed-bg/30 p-4">
                  <p className="mb-2 flex items-center gap-1.5 text-sm font-bold text-failed-fg"><AlertIcon className="h-4 w-4" />These rows won’t be imported</p>
                  <ul className="max-h-40 space-y-1 overflow-y-auto text-sm text-ink">
                    {withErrors.map((i) => (
                      <li key={i.key}><span className="font-bold">Row {i.lines.join(', ')}</span>{i.name ? ` (${i.name})` : ''}: {i.errors.join('; ')}</li>
                    ))}
                  </ul>
                </div>
              )}

              {preview.valid > 0 && (
                <div className="overflow-x-auto rounded-[14px] border border-line">
                  <table className="w-full min-w-[460px] text-sm">
                    <caption className="sr-only">Invoices that will be created</caption>
                    <thead><tr className="bg-tint text-left text-xs uppercase tracking-[0.12em] text-muted">
                      <th className="px-3 py-2">Row</th><th className="px-3 py-2">Customer</th><th className="px-3 py-2">Contact</th><th className="px-3 py-2 text-right">Total</th>
                    </tr></thead>
                    <tbody>
                      {preview.invoices.filter((i) => !i.errors.length).slice(0, 50).map((i) => (
                        <tr key={i.key} className="border-t border-rule">
                          <td className="px-3 py-2 text-muted">{i.lines.join(', ')}</td>
                          <td className="px-3 py-2 font-semibold text-ink">{i.name}{i.items > 1 ? <span className="font-normal text-muted"> · {i.items} items</span> : null}</td>
                          <td className="px-3 py-2 text-muted">{i.email || i.phone}</td>
                          <td className="px-3 py-2 text-right font-bold text-ink whitespace-nowrap">{kes(i.total)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {preview.valid > 50 && <p className="border-t border-rule px-3 py-2 text-xs text-muted">and {preview.valid - 50} more</p>}
                </div>
              )}

              <fieldset>
                <legend className={ui.label}>Send them now</legend>
                <div className="flex flex-wrap gap-4">
                  <label className="flex min-h-11 items-center gap-2 text-[15px] text-ink">
                    <input type="checkbox" checked={send.email} onChange={(e) => setSend((s) => ({ ...s, email: e.target.checked }))} className="h-5 w-5 accent-forest" />By email
                  </label>
                  <label className="flex min-h-11 items-center gap-2 text-[15px] text-ink">
                    <input type="checkbox" checked={send.sms} onChange={(e) => setSend((s) => ({ ...s, sms: e.target.checked }))} className="h-5 w-5 accent-forest" />By SMS
                  </label>
                </div>
                <p className="text-xs text-muted">Leave both off to create them without sending. You can send each one later.</p>
              </fieldset>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
