import { AlertIcon, ArrowRightIcon } from '../Icons';

// Checkbox with its <label>, 44px tall row.
export function Checkbox({ id, label, ...inputProps }) {
  return (
    <label htmlFor={id} className="flex min-h-11 cursor-pointer items-center gap-3 text-[15px] text-ink">
      <input id={id} type="checkbox" {...inputProps} className="h-5 w-5 shrink-0 cursor-pointer accent-forest" />
      {label}
    </label>
  );
}

// Full-width primary button. While loading: disabled (no double submit), the
// arrow becomes a spinner (static when reduced motion is preferred), label swaps.
export function SubmitButton({ loading = false, loadingLabel, children, type = 'submit', onClick }) {
  return (
    <button type={type} onClick={onClick} disabled={loading} aria-busy={loading || undefined}
      className="w-full h-[58px] rounded-[18px] bg-forest text-lime font-bold text-[17px] inline-flex items-center justify-center gap-2.5 transition-colors hover:bg-forest-2 disabled:cursor-progress disabled:hover:bg-forest">
      {loading ? loadingLabel : children}
      {loading
        ? <span aria-hidden="true" className="w-5 h-5 rounded-full border-[2.5px] border-lime/35 border-t-lime animate-spin motion-reduce:animate-none" />
        : <ArrowRightIcon className="w-5 h-5" />}
    </button>
  );
}

// Secondary (outline) button, same height as the primary.
export function SecondaryButton({ children, onClick }) {
  return (
    <button type="button" onClick={onClick}
      className="w-full h-[58px] rounded-[18px] border-[1.5px] border-field bg-card text-ink font-bold text-[17px] transition-colors hover:border-forest">
      {children}
    </button>
  );
}

// Server / network error box (role="alert" announces it).
export function FormAlert({ children }) {
  if (!children) return null;
  return (
    <div role="alert" className="flex items-start gap-2 rounded-[14px] bg-failed-bg px-4 py-3 text-sm font-medium text-failed-fg">
      <AlertIcon className="w-4 h-4 shrink-0 mt-0.5" />
      <span>{children}</span>
    </div>
  );
}
