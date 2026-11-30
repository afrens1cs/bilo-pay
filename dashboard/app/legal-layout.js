import Link from 'next/link';
import { LEGAL } from '@/lib/legal';
import Rings from '@/components/bilopay/Rings';
import { BoltIcon } from '@/components/bilopay/Icons';

const LINKS = [
  { id: 'privacy', href: '/privacy', label: 'Privacy' },
  { id: 'terms',   href: '/terms',   label: 'Terms' },
];

// Shared shell for the public legal pages (server component).
export function LegalPage({ title, current, children }) {
  return (
    <div className="min-h-screen bg-cream">
      <div className="relative overflow-hidden bg-forest text-white">
        <Rings className="-top-24 -right-24 w-[340px] h-[340px]" />

        <header className="relative max-w-3xl mx-auto px-4 sm:px-6 pt-6 flex items-center justify-between gap-4">
          <Link href="/" className="flex items-center gap-2.5 rounded-[12px]">
            <span className="w-9 h-9 rounded-[11px] bg-lime text-forest flex items-center justify-center shrink-0">
              <BoltIcon className="w-[18px] h-[18px]" />
            </span>
            <span className="font-display font-extrabold text-xl tracking-tight">{LEGAL.operatorShort}</span>
          </Link>
          <nav aria-label="Legal" className="flex gap-1">
            {LINKS.map(({ id, href, label }) => (
              <Link key={id} href={href} aria-current={current === id ? 'page' : undefined}
                className={`min-h-11 px-4 inline-flex items-center rounded-full text-sm font-bold transition-colors ${
                  current === id ? 'bg-forest-3 text-lime' : 'text-white/80 hover:text-white hover:bg-forest-2'
                }`}>
                {label}
              </Link>
            ))}
          </nav>
        </header>

        <div className="relative max-w-3xl mx-auto px-4 sm:px-6 pt-12 pb-14 sm:pt-16 sm:pb-20">
          <p className="text-xs font-bold uppercase tracking-[0.16em] text-white/75">Legal</p>
          <h1 className="mt-2 font-display font-extrabold text-[clamp(36px,7vw,52px)] leading-[1.02] tracking-tight">{title}</h1>
          <p className="mt-4 text-sm text-white/80">
            Effective <span className="text-lime font-bold">{LEGAL.effectiveDate}</span> · {LEGAL.operator}
          </p>
        </div>
      </div>

      <main className="max-w-3xl mx-auto px-4 sm:px-6 -mt-8 pb-16 relative">
        <article className="rounded-[24px] bg-card border border-line px-5 py-8 sm:px-10 sm:py-10
          space-y-9 text-[16px] leading-[1.75] text-ink
          [&_h2]:font-display [&_h2]:font-extrabold [&_h2]:text-[22px] [&_h2]:leading-tight [&_h2]:mb-3
          [&_section+section]:border-t [&_section+section]:border-rule [&_section+section]:pt-9
          [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:space-y-2 [&_li]:marker:text-forest
          [&_strong]:font-bold
          [&_a]:font-bold [&_a]:text-forest [&_a]:underline [&_a]:decoration-lime [&_a]:decoration-2 [&_a]:underline-offset-4 hover:[&_a]:decoration-forest">
          {children}
        </article>
        <p className="mt-8 text-center text-sm text-muted">
          Questions? Contact {LEGAL.operator} at <span className="font-bold text-ink">{LEGAL.contactEmail}</span>
        </p>
      </main>
    </div>
  );
}
