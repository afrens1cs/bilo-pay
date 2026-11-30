'use client';
import { useState } from 'react';
import { downloadReport } from '@/lib/api';

const FORMATS = [['csv', 'CSV'], ['xlsx', 'Excel'], ['pdf', 'PDF']];

// CSV / Excel / PDF statement for a date range (built on the server).
export default function ExportButtons({ user, range, showToast, compact = false }) {
  const [busy, setBusy] = useState(null);
  async function go(format) {
    setBusy(format);
    try { await downloadReport(user, format, range); }
    catch (e) { showToast?.(e.message, 'error'); }
    finally { setBusy(null); }
  }
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="Export">
      {FORMATS.map(([f, label]) => (
        <button key={f} type="button" onClick={() => go(f)} disabled={!!busy}
          className={`inline-flex min-h-11 items-center rounded-[12px] border border-line ${compact ? 'px-3' : 'px-4'} text-sm font-bold text-ink transition-colors hover:border-forest hover:text-forest disabled:opacity-50`}>
          {busy === f ? 'Preparing…' : label}
        </button>
      ))}
    </div>
  );
}
