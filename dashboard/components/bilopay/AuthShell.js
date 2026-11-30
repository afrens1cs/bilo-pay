import Image from 'next/image';
import Rings from './Rings';
import { BoltIcon, CheckIcon } from './Icons';

const POINTS = [
  'M-Pesa STK push on every invoice',
  'Payments recorded the moment they land',
  'Receipts and reminders sent for you',
];

// Split auth layout: forest brand panel + cream form panel. Stacks below lg.
// `image` (optional): a photo behind the brand panel, under a forest scrim that
// keeps the white/lime text readable.
// `card` (optional): the page renders its own card (see ./auth/AuthCard). The
// brand panel is then hidden below 900px and shown at full desktop layout from
// 900px; the cream side centres the card with a faint ring graphic behind it.
export default function AuthShell({ top, eyebrow, title, subtitle, children, footer, image, card = false }) {
  return (
    <div className={`min-h-screen flex bg-cream ${card ? 'flex-row' : 'flex-col lg:flex-row'}`}>
      <aside className={card
        ? 'relative overflow-hidden bg-forest text-white hidden min-[900px]:flex min-[900px]:w-[46%] p-14 flex-col justify-between'
        : 'relative overflow-hidden bg-forest text-white px-6 py-8 sm:px-10 lg:p-14 lg:w-[46%] flex flex-col gap-8 lg:gap-0 lg:justify-between'}>
        {image ? (
          <>
            <Image src={image.src} alt={image.alt || ''} fill priority sizes={card ? '(min-width: 900px) 46vw, 1px' : '(min-width: 1024px) 46vw, 100vw'}
              className="object-cover" style={{ objectPosition: image.position || 'center' }} />
            {/* Scrim: solid behind the logo + headline at the top, clearing towards the
                middle so the photo's focal point (sign + phone) shows; a light band at
                the bottom keeps the footer line readable. */}
            <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-b from-forest from-15% via-forest/75 via-40% to-forest/0 to-70%" />
            <div aria-hidden="true" className="absolute inset-x-0 bottom-0 h-28 bg-gradient-to-t from-forest/85 to-transparent" />
          </>
        ) : (
          <Rings className="-bottom-32 -right-32 w-[380px] h-[380px]" />
        )}
        <div className="relative flex items-center gap-3">
          <span className="w-10 h-10 rounded-[12px] bg-lime text-forest flex items-center justify-center shrink-0">
            <BoltIcon className="w-5 h-5" />
          </span>
          <span className="font-display font-extrabold text-2xl tracking-tight">BiloPay</span>
        </div>

        <div className={card ? `relative block ${image ? 'mt-10 mb-auto' : ''}` : `relative hidden sm:block ${image ? 'lg:mt-10 lg:mb-auto' : ''}`}>
          <p className="font-display font-extrabold text-[clamp(34px,4.4vw,52px)] leading-[1.02] tracking-tight max-w-[14ch]">
            Get paid on M-Pesa, <span className="text-lime">without the chasing.</span>
          </p>
          <ul className={`mt-8 space-y-3 ${image ? 'hidden' : ''}`}>
            {POINTS.map((p) => (
              <li key={p} className="flex items-center gap-3 text-white/85">
                <span className="w-6 h-6 rounded-full bg-forest-3 text-lime flex items-center justify-center shrink-0">
                  <CheckIcon className="w-3.5 h-3.5" />
                </span>
                {p}
              </li>
            ))}
          </ul>
        </div>

        <p className={`relative ${card ? 'block' : 'hidden lg:block'} text-sm ${image ? 'self-start rounded-full bg-forest/85 px-3 py-1.5 text-white' : 'text-white/70'}`}>Secured by BiloPay</p>
      </aside>

      {card ? (
        <main className="relative flex-1 min-w-0 overflow-hidden flex items-center justify-center px-4 py-12 min-[900px]:px-8">
          {/* Faint rings, top-left; sits behind the card (z-0) so it can never cover the form. */}
          <svg aria-hidden="true" focusable="false" viewBox="0 0 240 240" className="pointer-events-none absolute -top-20 -left-20 w-60 h-60 z-0">
            {[40, 80, 118].map((r) => <circle key={r} cx="120" cy="120" r={r} fill="none" stroke="#0D2B22" strokeOpacity="0.07" strokeWidth="1.5" />)}
          </svg>
          <div className="relative z-10 w-full max-w-[460px]">{children}</div>
        </main>
      ) : (
      <main className="flex-1 flex items-start lg:items-center justify-center px-4 py-10 sm:px-8 lg:py-14">
        <div className="w-full max-w-[420px]">
          {top && <div className="mb-8">{top}</div>}
          {eyebrow && <p className="text-xs font-bold uppercase tracking-[0.16em] text-muted">{eyebrow}</p>}
          <h1 className="mt-2 font-display font-extrabold text-[clamp(32px,7vw,40px)] leading-[1.05] tracking-tight text-ink">{title}</h1>
          {subtitle && <p className="mt-3 text-muted">{subtitle}</p>}
          <div className="mt-8">{children}</div>
          {footer && <p className="mt-6 text-center text-sm text-muted">{footer}</p>}
        </div>
      </main>
      )}
    </div>
  );
}

// Optional marker for field labels.
export function Optional() {
  return <span className="font-normal text-muted"> (optional)</span>;
}
