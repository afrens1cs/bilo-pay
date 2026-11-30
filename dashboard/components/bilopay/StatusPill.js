import { AlertIcon, CheckIcon, PendingIcon, XIcon } from './Icons';

// Icon + text, never colour alone.
const STATUS = {
  success: { label: 'Success', Icon: CheckIcon,   cls: 'bg-success-bg text-success-fg' },
  pending: { label: 'Pending', Icon: PendingIcon, cls: 'bg-pending-bg text-pending-fg' },
  failed:  { label: 'Failed',  Icon: XIcon,       cls: 'bg-failed-bg text-failed-fg' },
  timed_out: { label: 'Timed out', Icon: AlertIcon, cls: 'bg-failed-bg text-failed-fg' },
};

export default function StatusPill({ status }) {
  const s = STATUS[status] || STATUS.pending;
  const label = STATUS[status] ? s.label : (status ? String(status) : s.label);
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[13px] font-bold capitalize whitespace-nowrap ${s.cls}`}>
      <s.Icon className="w-3.5 h-3.5" />
      {label}
    </span>
  );
}
