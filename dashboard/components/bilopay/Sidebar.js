import { BoltIcon, SignOutIcon } from './Icons';

// Dark forest sidebar. Below 820px it stacks above the content (nav becomes a row).
export default function Sidebar({ items, active, onSelect, merchantName, onSignOut }) {
  const initial = (merchantName || 'B').trim().charAt(0).toUpperCase();
  return (
    <aside className="bg-forest text-white shrink-0 w-full min-[820px]:w-[244px] min-[820px]:h-screen min-[820px]:sticky min-[820px]:top-0 flex flex-col px-4 py-5 min-[820px]:py-7 gap-5 min-[820px]:gap-8">
      <div className="flex items-center gap-3 px-2">
        <span className="w-10 h-10 rounded-[12px] bg-lime text-forest flex items-center justify-center shrink-0">
          <BoltIcon className="w-5 h-5" />
        </span>
        <span className="font-display font-extrabold text-2xl tracking-tight">BiloPay</span>
      </div>

      <nav aria-label="Main" className="flex min-[820px]:flex-col gap-1 overflow-x-auto min-[820px]:flex-1">
        {items.map(({ id, label, icon: Icon }) => {
          const isActive = active === id;
          return (
            <button key={id} type="button" onClick={() => onSelect(id)} aria-current={isActive ? 'page' : undefined}
              className={`flex items-center gap-3 min-h-11 px-4 rounded-[14px] text-[15px] font-medium whitespace-nowrap transition-colors ${
                isActive ? 'bg-forest-3 text-lime' : 'text-white/80 hover:bg-forest-2 hover:text-white'
              }`}>
              <Icon className="w-5 h-5 shrink-0" />{label}
            </button>
          );
        })}
      </nav>

      <div className="flex items-center gap-3 rounded-[18px] bg-forest-2 p-3">
        <span className="w-10 h-10 rounded-full bg-lime text-forest font-display font-extrabold flex items-center justify-center shrink-0">
          {initial}
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-bold truncate">{merchantName || 'Your business'}</p>
          <p className="text-xs text-white/70">Merchant account</p>
        </div>
        <button type="button" onClick={onSignOut} aria-label="Sign out" title="Sign out"
          className="w-11 h-11 shrink-0 rounded-[12px] flex items-center justify-center text-white/70 hover:bg-forest-3 hover:text-lime transition-colors">
          <SignOutIcon className="w-5 h-5" />
        </button>
      </div>
    </aside>
  );
}
