import { CheckIcon } from './Icons';

export default function MpesaSetupCard({ type, shortcode, accountNumber }) {
  const rows = [
    ['Type', type, false],
    ['Shortcode', shortcode, true],
    // A Paybill with no fixed account number is paid to each student's name.
    ...(accountNumber ? [['Account no.', accountNumber, true]]
      : type === 'paybill' ? [['Account no.', 'STUDENT’S FULL NAME', false]] : []),
  ];
  return (
    <section className="rounded-[24px] bg-card border border-line p-7 flex-[2_1_260px] min-w-0">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-display font-extrabold text-2xl text-ink">M-Pesa setup</h2>
        <span className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[13px] font-bold bg-success-bg text-success-fg">
          <CheckIcon className="w-3.5 h-3.5" />Active
        </span>
      </div>
      <dl className="mt-5 divide-y divide-rule">
        {rows.map(([k, v, mono]) => (
          <div key={k} className="flex items-center justify-between gap-4 py-3">
            <dt className="text-sm text-muted">{k}</dt>
            <dd className={`text-ink font-medium text-right truncate ${mono ? 'font-mono text-sm' : k === 'Type' ? 'capitalize' : ''}`}>{v || '—'}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
