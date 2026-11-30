'use client';

// Demo account state, kept in localStorage so a refresh keeps the family,
// enrolments and payments. Storage can be unavailable (private mode), so every
// access is guarded and the app still works in-memory.

import { useCallback, useEffect, useState } from 'react';

const KEY = 'dck-mock-portal-v2';

export const SEED = {
  signedIn: false,
  family: {
    parentName: 'Jane Mwangi',
    email: 'riekotijani@gmail.com', // demo: invoice + receipt land in this inbox
    phone: '254712345678',
    altName: '',
    altPhone: '',
    address: 'Lavington, Nairobi',
  },
  students: [
    {
      id: 's1',
      firstName: 'Amani',
      middleName: '',
      lastName: 'Mwangi',
      dob: '2015-12-31',
      gender: 'Male',
      level: 'Ballet Grade 3',
      studio: 'LAVINGTON',
      email: '',
      phone: '',
      isNew: true,
      enrolments: [],
    },
  ],
  payments: [], // { id, date, method, amount, reference, internalRef, invoiceId, status, confirmed }
  chat: [],
};

function load() {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return SEED;
    const saved = JSON.parse(raw);
    // The product was renamed BiloHub → BiloPay; upgrade payments saved under the old name.
    if (Array.isArray(saved.payments)) {
      saved.payments = saved.payments.map((p) => (p.method === 'M-Pesa (BiloHub)' ? { ...p, method: 'M-Pesa (BiloPay)' } : p));
    }
    return { ...SEED, ...saved };
  } catch {
    return SEED;
  }
}

export function usePortalState() {
  const [state, setState] = useState(SEED);
  const [ready, setReady] = useState(false);

  useEffect(() => { setState(load()); setReady(true); }, []);

  useEffect(() => {
    if (!ready) return;
    try { window.localStorage.setItem(KEY, JSON.stringify(state)); } catch {}
  }, [state, ready]);

  const update = useCallback((fn) => setState((s) => fn(s)), []);
  const reset = useCallback(() => setState({ ...SEED, signedIn: true }), []);

  return { state, update, reset, ready };
}
