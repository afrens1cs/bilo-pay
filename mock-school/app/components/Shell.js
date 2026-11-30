'use client';

import { useState } from 'react';
import { Icon } from './ui';
import { SCHOOL } from '../lib/data';

export function TopBar({ onMenu, onBack, showTerm, email, onSignOut, onReset }) {
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <header className="sticky top-0 z-30 flex h-16 items-center bg-primary px-4 text-white shadow">
      <button onClick={onMenu} className="rounded-full p-2 hover:bg-white/10" aria-label="Menu">
        <Icon name="menu" />
      </button>
      {onBack ? (
        <button onClick={onBack} className="ml-2 rounded-full p-2 hover:bg-white/10" aria-label="Back">
          <Icon name="back" />
        </button>
      ) : (
        <span className="w-12" />
      )}
      <h1 className="ml-6 text-xl font-medium sm:ml-20">School</h1>

      <div className="ml-auto flex items-center gap-2">
        {showTerm && (
          <span className="hidden items-center text-lg sm:flex">
            {SCHOOL.term}
            <Icon name="arrow" className="ml-2 h-6 w-6" />
          </span>
        )}
        <div className="relative">
          <button onClick={() => setMenuOpen((o) => !o)} className="rounded-full p-2 hover:bg-white/10" aria-label="Account">
            <Icon name="account" />
          </button>
          {menuOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setMenuOpen(false)} />
              <div className="absolute right-0 z-50 mt-1 w-64 rounded bg-white py-2 text-slate-800 shadow-lg">
                <div className="flex items-center gap-3 px-4 py-3 text-sm">
                  <Icon name="mail" className="h-5 w-5 shrink-0" />
                  <span className="truncate">{email}</span>
                </div>
                <button
                  onClick={() => { setMenuOpen(false); onReset(); }}
                  className="flex w-full items-center gap-3 px-4 py-3 text-left text-sm hover:bg-slate-100"
                >
                  <Icon name="close" className="h-5 w-5" /> Reset demo data
                </button>
                <button
                  onClick={() => { setMenuOpen(false); onSignOut(); }}
                  className="flex w-full items-center gap-3 px-4 py-3 text-left text-sm hover:bg-slate-100"
                >
                  <Icon name="logout" className="h-5 w-5" /> Sign out
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </header>
  );
}

export function Drawer({ open, current, onNavigate, onClose }) {
  const items = [
    { id: 'home', label: 'Home', icon: 'home' },
    { id: 'family', label: 'My Family', icon: 'person' },
  ];
  if (!open) return null;
  return (
    <>
      {/* Overlay only on small screens; on desktop the drawer sits beside content. */}
      <div className="fixed inset-0 top-16 z-20 bg-black/30 md:hidden" onClick={onClose} />
      <nav className="fixed bottom-0 left-0 top-16 z-20 w-64 border-r border-slate-200 bg-white md:w-72">
        {items.map((it) => (
          <button
            key={it.id}
            onClick={() => onNavigate(it.id)}
            className={`flex w-full items-center gap-3 border-b border-slate-100 px-4 py-3 text-left text-[15px] hover:bg-slate-50 ${
              current === it.id ? 'bg-slate-50 font-medium' : ''
            }`}
          >
            <Icon name={it.icon} className="h-5 w-5" /> {it.label}
          </button>
        ))}
      </nav>
    </>
  );
}

export function Tabs({ tabs, active, onChange }) {
  return (
    <div className="flex overflow-x-auto border-b border-slate-200 bg-[#fafafa] px-2">
      {tabs.map((t) => (
        <button
          key={t.id}
          onClick={() => onChange(t.id)}
          className={`whitespace-nowrap border-b-2 px-4 py-3 text-sm tracking-wide sm:px-6 ${
            active === t.id ? 'border-primary text-primary' : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}
