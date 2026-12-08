// Dashboard sign-in: verifies a Supabase Auth access token and finds the
// business it belongs to (businesses.auth_user_id). Tokens are checked locally:
//  - projects on asymmetric JWT signing keys (the default for new projects)
//    via the project's public JWKS, fetched once and cached by jose;
//  - legacy HS256 projects via SUPABASE_JWT_SECRET.
// Like Firebase's verifyIdToken, a token stays valid until it expires (1 h by
// default) even after sign-out.

const { jwtVerify, createRemoteJWKSet, decodeProtectedHeader } = require('jose');
const db = require('./db');

const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const ISSUER = `${SUPABASE_URL}/auth/v1`;
const HS_SECRET = process.env.SUPABASE_JWT_SECRET ? new TextEncoder().encode(process.env.SUPABASE_JWT_SECRET) : null;
let jwks = null;

class AuthError extends Error {
  constructor(message, status = 401) { super(message); this.status = status; }
}

async function verifyAccessToken(token) {
  if (!SUPABASE_URL) throw new Error('SUPABASE_URL is not set');
  let alg;
  try { ({ alg } = decodeProtectedHeader(token)); } catch { throw new AuthError('Malformed token'); }
  let key;
  if (alg === 'HS256') {
    if (!HS_SECRET) throw new AuthError('HS256 tokens need SUPABASE_JWT_SECRET');
    key = HS_SECRET;
  } else {
    jwks = jwks || createRemoteJWKSet(new URL(`${ISSUER}/.well-known/jwks.json`));
    key = jwks;
  }
  try {
    const { payload } = await jwtVerify(token, key, { issuer: ISSUER, audience: 'authenticated' });
    if (!payload.sub) throw new AuthError('Token has no subject');
    return payload;
  } catch (e) {
    if (e instanceof AuthError) throw e;
    // JWKS fetch problems (timeout, non-200, network error) are ours, not the caller's.
    if (!e.code || e.code === 'ERR_JWKS_TIMEOUT' || e.code === 'ERR_JOSE_GENERIC') throw e;
    throw new AuthError('Invalid token');
  }
}

// auth user id -> business id. Short cache: one lookup per user per minute.
const CACHE_MS = 60_000;
const cache = new Map();

async function businessIdFor(authUserId) {
  const hit = cache.get(authUserId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.id;
  const row = await db.one('select id from businesses where auth_user_id = $1', [authUserId]);
  if (row) {
    if (cache.size > 5000) cache.clear();
    cache.set(authUserId, { id: row.id, at: Date.now() });
  }
  return row?.id || null;
}

// -> { uid: businessId, email, authUserId }. Throws AuthError (401/403).
async function authenticate(token) {
  const claims = await verifyAccessToken(token);
  const uid = await businessIdFor(claims.sub);
  if (!uid) throw new AuthError('No business is linked to this account', 403);
  return { uid, email: claims.email || null, authUserId: claims.sub };
}

module.exports = { authenticate, verifyAccessToken, AuthError };
