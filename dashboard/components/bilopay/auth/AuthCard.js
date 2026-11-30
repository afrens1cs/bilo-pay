import { ShieldIcon } from '../Icons';

// White auth card (max 460px) with the "Secured by" line under a thin divider.
export default function AuthCard({ children }) {
  return (
    <section className="w-full rounded-[28px] bg-card border border-line p-6 min-[480px]:p-10">
      {children}
      <div className="mt-8 border-t border-rule pt-6 flex items-center justify-center gap-2 text-[13px] text-muted">
        <ShieldIcon className="w-4 h-4 shrink-0" />
        Secured by BiloPay
      </div>
    </section>
  );
}

// Eyebrow + h1 + helper text used at the top of each auth card.
export function AuthHeading({ eyebrow, title, children }) {
  return (
    <div className="mt-8">
      <p className="text-xs font-bold uppercase tracking-[0.12em] text-muted">{eyebrow}</p>
      <h1 className="mt-2 font-display font-extrabold text-[clamp(32px,8vw,40px)] leading-[1.05] tracking-[-0.02em] text-ink">{title}</h1>
      {children && <p className="mt-3 text-base text-muted">{children}</p>}
    </div>
  );
}
