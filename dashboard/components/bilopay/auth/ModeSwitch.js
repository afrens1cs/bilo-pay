import Link from 'next/link';

const MODES = [
  { id: 'signin', href: '/login',  label: 'Sign in' },
  { id: 'signup', href: '/signup', label: 'Create account' },
];

// Two-option segmented control. Each option is a real link to its route.
export default function ModeSwitch({ active }) {
  return (
    <nav aria-label="Account" className="flex gap-1.5 rounded-[16px] bg-cream p-1.5">
      {MODES.map(({ id, href, label }) => {
        const isActive = id === active;
        return (
          <Link key={id} href={href} aria-current={isActive ? 'page' : undefined}
            className={`flex-1 min-h-11 inline-flex items-center justify-center rounded-[12px] px-3 text-sm font-bold transition-colors ${
              isActive ? 'bg-forest text-lime' : 'text-muted hover:text-ink hover:bg-card'
            }`}>
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
