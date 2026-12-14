// Supabase client for the dashboard (replaces lib/firebase.js).
//
// Pages work with `user = { uid, email, id, displayName }`, where `uid` is the
// BUSINESS id (for accounts moved from Firebase, the old Firebase UID), so all
// existing `user.uid` code and the backend's business ids stay the same.
// `id` is the Supabase Auth user id.
import { createClient } from '@supabase/supabase-js';

const REMEMBER_KEY = 'bilopay.remember';

// "Keep me signed in": the session is kept in localStorage (survives browser
// restarts) or sessionStorage (cleared when the tab/window closes).
// Guards are required because this module is also imported during SSR on the
// server where `window` does not exist.
const sessionStore = {
  getItem: (k) => {
    if (typeof window === 'undefined') return null;
    return window.localStorage.getItem(k) ?? window.sessionStorage.getItem(k);
  },
  setItem: (k, v) => {
    if (typeof window === 'undefined') return;
    const keep = window.localStorage.getItem(REMEMBER_KEY) !== 'false';
    (keep ? window.localStorage : window.sessionStorage).setItem(k, v);
    (keep ? window.sessionStorage : window.localStorage).removeItem(k);
  },
  removeItem: (k) => {
    if (typeof window === 'undefined') return;
    window.localStorage.removeItem(k);
    window.sessionStorage.removeItem(k);
  },
};

export function setRememberMe(on) {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(REMEMBER_KEY, on ? 'true' : 'false');
}

// Created on first use in the browser (pages are also pre-rendered on the server).
let client = null;
export function supabase() {
  if (!client) {
    client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
      auth: { storage: sessionStore, persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    });
  }
  return client;
}

// ── Row shape ─────────────────────────────────────────────────────────────────
// Columns are snake_case; the dashboard code uses the camelCase names it had on
// Firestore. JSON columns (line items, delivery, …) already hold camelCase keys.
const camelKey = (s) => s.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
const snakeKey = (s) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
export const camel = (row) => (row ? Object.fromEntries(Object.entries(row).map(([k, v]) => [camelKey(k), v])) : row);
export const camelRows = (rows) => (rows || []).map(camel);
export const snake = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined).map(([k, v]) => [snakeKey(k), v]));

// Milliseconds for a timestamp column (ISO string) — for sorting.
export const ms = (v) => (v ? new Date(v).getTime() || 0 : 0);

function check({ data, error }) {
  if (error) throw new Error(error.message);
  return data;
}

// ── Auth ──────────────────────────────────────────────────────────────────────
async function resolve(session) {
  const authUser = session.user;
  const row = check(await supabase().from('businesses').select('*').eq('auth_user_id', authUser.id).maybeSingle());
  const biz = camel(row);
  return {
    user: {
      uid: biz?.id || null,
      id: authUser.id,
      email: authUser.email || null,
      displayName: authUser.user_metadata?.display_name || biz?.displayName || null,
    },
    biz,
  };
}

// Calls cb({ user, biz }) when someone is signed in, cb(null) when not — once
// at start and again on sign-in / sign-out (like Firebase's onAuthStateChanged).
// Returns the unsubscribe function.
export function onAuthChange(cb) {
  let last;
  let alive = true;
  const { data } = supabase().auth.onAuthStateChange((event, session) => {
    if (event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') return;
    const id = session?.user?.id || null;
    if (event !== 'INITIAL_SESSION' && id === last) return;
    last = id;
    // Supabase calls must not be awaited inside this callback: defer.
    setTimeout(async () => {
      if (!alive) return;
      if (!session) { cb(null); return; }
      try { const r = await resolve(session); if (alive) cb(r); } catch { if (alive) cb(null); }
    }, 0);
  });
  return () => { alive = false; data.subscription.unsubscribe(); };
}

export const signOut = () => supabase().auth.signOut();

// Access token for backend calls (refreshed when needed). Same call shape as
// Firebase's getIdToken(user).
export async function getIdToken() {
  const { data } = await supabase().auth.getSession();
  if (!data.session) throw new Error('You are signed out. Sign in again.');
  return data.session.access_token;
}

// ── Writes ────────────────────────────────────────────────────────────────────
// Settings the business may edit itself (columns granted in the schema).
export async function updateBusiness(businessId, fields) {
  const rows = check(await supabase().from('businesses').update(snake(fields)).eq('id', businessId).select('id'));
  if (!rows?.length) throw new Error('Couldn’t save: your business profile wasn’t found');
}

// ── Live queries (replaces Firestore onSnapshot) ──────────────────────────────
// Runs load() now, and again (debounced) whenever a watched table changes or the
// Realtime connection (re)subscribes, so nothing missed while offline is lost.
// `watch`: [{ table, filter }] with a Realtime filter such as 'business_id=eq.abc'.
// Returns the unsubscribe function.
export function liveQuery({ name, watch, load, onData, onError }) {
  let alive = true;
  let timer = null;
  let seq = 0;
  const run = async () => {
    const n = ++seq;
    try { const d = await load(); if (alive && n === seq) onData(d); } catch (e) { if (alive && n === seq) onError?.(e); }
  };
  const soon = () => { clearTimeout(timer); timer = setTimeout(run, 200); };

  run();
  let channel = supabase().channel(`${name}-${Math.random().toString(36).slice(2, 10)}`);
  for (const { table, filter } of watch) {
    channel = channel.on('postgres_changes', { event: '*', schema: 'public', table, ...(filter ? { filter } : {}) }, soon);
  }
  let subscribedOnce = false;
  channel.subscribe((status) => {
    if (status !== 'SUBSCRIBED') return;
    if (subscribedOnce) soon(); // reconnected: catch up
    subscribedOnce = true;
  });
  return () => { alive = false; clearTimeout(timer); supabase().removeChannel(channel); };
}
