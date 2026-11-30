import { AlertIcon } from '../Icons';

// Labelled input with an optional leading icon, an optional element at the right
// of the label row (labelAside) and of the input (trailing), and an inline error
// wired up with aria-invalid + aria-describedby. An optional hint sits under the
// input and is announced together with any error.
export default function TextField({ id, label, labelAside, icon: Icon, error, hint, trailing, inputRef, mono = false, className = '', ...inputProps }) {
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const describedBy = [error && errorId, hint && hintId].filter(Boolean).join(' ') || undefined;
  return (
    <div className={className}>
      <div className="mb-2 flex items-center justify-between gap-3">
        <label htmlFor={id} className="text-sm font-bold text-ink">{label}</label>
        {labelAside}
      </div>
      <div className="relative">
        {Icon && <Icon className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-muted" />}
        <input id={id} ref={inputRef} {...inputProps}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={describedBy}
          className={`w-full h-[54px] rounded-[16px] bg-card border-[1.5px] ${Icon ? 'pl-12' : 'pl-4'} ${trailing ? 'pr-[76px]' : 'pr-4'}
            ${mono ? 'font-mono tracking-wide' : 'font-sans'} text-base text-ink placeholder:text-muted/80 transition-colors
            focus:outline focus:outline-[3px] focus:outline-lime focus:outline-offset-0
            ${error ? 'border-failed-fg' : 'border-field focus:border-forest'}`} />
        {trailing}
      </div>
      {error && (
        <p id={errorId} className="mt-2 flex items-start gap-1.5 text-[13px] leading-snug text-failed-fg">
          <AlertIcon className="w-4 h-4 shrink-0 mt-px" />
          {error}
        </p>
      )}
      {hint && <p id={hintId} className="mt-2 text-[13px] text-muted">{hint}</p>}
    </div>
  );
}
