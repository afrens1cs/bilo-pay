'use client';
import { useCallback, useEffect, useState } from 'react';
import { getIdToken } from '@/lib/supabase';
import { readJson } from '@/lib/api';

const API_URL = process.env.NEXT_PUBLIC_PAYMENT_BASE_URL || '';

// Chart data computed server-side (backend GET /api/dashboard/stats) from the
// same 20 transactions the Overview shows.
// `refreshKey`: refetch (quietly, keeping the current charts) when it changes.
export function useDashboardStats(user, refreshKey) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!user) return undefined;
    let alive = true;
    getIdToken(user)
      .then((token) => fetch(`${API_URL}/api/dashboard/stats`, {
        headers: { Authorization: `Bearer ${token}`, 'ngrok-skip-browser-warning': 'true' },
      }))
      .then(readJson)
      .then((d) => {
        if (!alive) return;
        if (!d?.success) throw new Error(d?.error || 'Could not load chart data');
        setState({ data: d, error: null, loading: false });
      })
      .catch((e) => { if (alive) setState({ data: null, error: e.message || 'Could not load chart data', loading: false }); });
    return () => { alive = false; };
  }, [user, attempt, refreshKey]);

  const retry = useCallback(() => { setState((s) => ({ ...s, loading: true, error: null })); setAttempt((n) => n + 1); }, []);
  return { ...state, retry };
}
