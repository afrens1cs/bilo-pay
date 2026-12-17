'use client';
import { useEffect, useId, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { ui, Spinner } from '../Modal';
import { FormAlert } from '../auth/FormBits';
import { PlusIcon } from '../Icons';
import { FiTrash2 } from 'react-icons/fi';

const blank = () => ({ name: '', startsOn: '', endsOn: '' });

// The school's term dates. Used for "every term" expenses and to model
// fee-payment peaks at the start of each term in the Overview projections.
export default function SchoolTermsSection({ user }) {
  const ids = useId();
  const [terms, setTerms] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    apiFetch(user, '/api/expenses/terms').then((d) => setTerms(d.terms.length ? d.terms : [blank()])).catch((e) => { setError(e.message); setTerms([blank()]); });
  }, [user]);

  const set = (i, k) => (e) => { setSaved(false); setTerms((ts) => ts.map((t, j) => (j === i ? { ...t, [k]: e.target.value } : t))); };

  async function save(e) {
    e.preventDefault();
    setBusy(true); setError(''); setSaved(false);
    try {
      const list = terms.filter((t) => t.name || t.startsOn || t.endsOn);
      const d = await apiFetch(user, '/api/expenses/terms', { method: 'PUT', body: { terms: list } });
      setTerms(d.terms.length ? d.terms : [blank()]);
      setSaved(true);
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }

  return (
    <section aria-labelledby={`${ids}-t`} className="bg-card rounded-[24px] border border-line p-6 sm:p-8">
      <h2 id={`${ids}-t`} className="font-display font-extrabold text-xl text-ink">School terms</h2>
      <p className="mt-1 text-sm text-muted max-w-[62ch]">
        Enter this year’s (and next year’s) term dates. The Overview uses them to expect more fee payments in the first two weeks of each term,
        and “every term” expenses repeat on each term’s start date.
      </p>
      {!terms ? <p className="mt-6 flex items-center gap-2 text-sm text-muted"><Spinner />Loading</p> : (
        <form onSubmit={save} className="mt-6 space-y-4">
          {terms.map((t, i) => (
            <fieldset key={i} className="grid gap-3 sm:grid-cols-[1.2fr_1fr_1fr_auto] items-end">
              <legend className="sr-only">Term {i + 1}</legend>
              <div>
                <label htmlFor={`${ids}-n${i}`} className={ui.label}>Name</label>
                <input id={`${ids}-n${i}`} className={ui.input} placeholder={`Term ${i + 1} 2027`} maxLength={60} value={t.name} onChange={set(i, 'name')} />
              </div>
              <div>
                <label htmlFor={`${ids}-s${i}`} className={ui.label}>Starts</label>
                <input id={`${ids}-s${i}`} type="date" className={ui.input} value={t.startsOn} onChange={set(i, 'startsOn')} />
              </div>
              <div>
                <label htmlFor={`${ids}-e${i}`} className={ui.label}>Ends</label>
                <input id={`${ids}-e${i}`} type="date" className={ui.input} value={t.endsOn} min={t.startsOn || undefined} onChange={set(i, 'endsOn')} />
              </div>
              <button type="button" onClick={() => { setSaved(false); setTerms((ts) => (ts.length > 1 ? ts.filter((_, j) => j !== i) : [blank()])); }}
                aria-label={`Remove ${t.name || `term ${i + 1}`}`} className={ui.iconBtn}><FiTrash2 aria-hidden="true" /></button>
            </fieldset>
          ))}
          {terms.length < 12 && (
            <button type="button" onClick={() => setTerms((ts) => [...ts, blank()])} className={ui.addBtn}><PlusIcon className="h-4 w-4" />Add a term</button>
          )}
          {error && <FormAlert>{error}</FormAlert>}
          {saved && <p role="status" className="text-sm font-bold text-success-fg">Terms saved</p>}
          <div className="flex">
            <button type="submit" disabled={busy} aria-busy={busy || undefined} className={`${ui.primary} flex-none`}>{busy ? <><Spinner />Saving…</> : 'Save terms'}</button>
          </div>
        </form>
      )}
    </section>
  );
}
