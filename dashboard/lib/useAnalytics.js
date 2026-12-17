'use client';
import { useCallback, useEffect, useState } from 'react';
import { getIdToken } from '@/lib/supabase';
import { readJson } from '@/lib/api';

const API_URL = process.env.NEXT_PUBLIC_PAYMENT_BASE_URL || '';

// Profitability analytics, calculated server-side (GET /api/dashboard/analytics).
// Keeps the previous data on screen while a new range or refresh loads.
// `refreshKey`: refetch quietly when it changes (a payment or expense changed).
export function useAnalytics(user, range, refreshKey) {
  const [attempt, setAttempt] = useState(0);
  const key = `${range}|${attempt}|${refreshKey ?? ''}`;
  // `key` says which request the stored result answers: loading until it matches.
  const [state, setState] = useState({ key: null, data: null, error: null });

  useEffect(() => {
    if (!user) return undefined;
    let alive = true;
    getIdToken(user)
      .then((token) => fetch(`${API_URL}/api/dashboard/analytics?range=${encodeURIComponent(range)}`, {
        headers: { Authorization: `Bearer ${token}`, 'ngrok-skip-browser-warning': 'true' },
      }))
      .then(readJson)
      .then((d) => {
        if (!alive) return;
        if (!d?.success) throw new Error(d?.error || 'Could not load your analytics');
        setState({ key, data: d, error: null });
      })
      .catch((e) => { if (alive) setState((s) => ({ key, data: s.data, error: e.message || 'Could not load your analytics' })); });
    return () => { alive = false; };
  }, [user, range, key]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { data: state.data, error: state.error, loading: state.key !== key, retry };
}
