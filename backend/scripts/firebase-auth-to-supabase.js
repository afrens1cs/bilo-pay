// One-off cut-over step after scripts/firestore-to-supabase.js:
//  1. Firebase Auth users -> Supabase Auth users, linked to their existing
//     business (app_metadata.business_id = Firebase UID; the
//     on_auth_user_created trigger sets businesses.auth_user_id).
//     Passwords can't be carried over: users are created WITHOUT one and set a
//     new one through "Forgot password" (or --send-reset emails them a link).
//  2. Business logos: copied from their Firebase Storage URL to the Supabase
//     `logos` bucket, and businesses.logo_url is pointed at the copy.
//
//   node scripts/firebase-auth-to-supabase.js                 # dry run: report only
//   node scripts/firebase-auth-to-supabase.js --commit        # create users, copy logos
//   node scripts/firebase-auth-to-supabase.js --commit --send-reset --redirect https://dash.example.com/reset-password/update
//
// Safe to re-run: businesses already linked to a Supabase user are skipped, and
// logos already on Supabase are left alone.
// Needs FIREBASE_SERVICE_ACCOUNT_JSON (source), DATABASE_URL, SUPABASE_URL and
// SUPABASE_SERVICE_ROLE_KEY. Note: Supabase's built-in email sender is heavily
// rate limited; configure custom SMTP before using --send-reset on many users.
require('dotenv').config();
const admin = require('firebase-admin');
const db = require('../src/config/db');

const COMMIT = process.argv.includes('--commit');
const SEND_RESET = process.argv.includes('--send-reset');
const redirectIdx = process.argv.indexOf('--redirect');
const REDIRECT = redirectIdx >= 0 ? process.argv[redirectIdx + 1] : null;

const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
for (const [name, v] of [['FIREBASE_SERVICE_ACCOUNT_JSON', process.env.FIREBASE_SERVICE_ACCOUNT_JSON], ['SUPABASE_URL', SUPABASE_URL], ['SUPABASE_SERVICE_ROLE_KEY', KEY]]) {
  if (!v) { console.error(`${name} is not set`); process.exit(2); }
}
if (SEND_RESET && !REDIRECT) { console.error('--send-reset needs --redirect <dashboard>/reset-password/update'); process.exit(2); }

admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON)) });
const headers = { apikey: KEY, Authorization: `Bearer ${KEY}` };

async function supa(path, { method = 'GET', body, raw, contentType = 'application/json', extra = {} } = {}) {
  const res = await fetch(`${SUPABASE_URL}${path}`, {
    method,
    headers: { ...headers, ...(body !== undefined || raw ? { 'Content-Type': contentType } : {}), ...extra },
    body: raw || (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path.split('?')[0]} -> HTTP ${res.status}: ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

async function listFirebaseUsers() {
  const users = [];
  let pageToken;
  do {
    const page = await admin.auth().listUsers(1000, pageToken);
    users.push(...page.users);
    pageToken = page.pageToken;
  } while (pageToken);
  return users;
}

async function users(report) {
  const businesses = new Map((await db.query('select id, auth_user_id from businesses')).map((b) => [b.id, b]));
  for (const u of await listFirebaseUsers()) {
    const biz = businesses.get(u.uid);
    if (!biz) { report.skipped.push(`${u.uid} (${u.email || 'no email'}): no business row, not imported`); continue; }
    if (biz.authUserId) { report.already.push(u.uid); continue; }
    if (!u.email) { report.skipped.push(`${u.uid}: no email, can't sign in with a password`); continue; }
    if (u.disabled) { report.skipped.push(`${u.uid} (${u.email}): disabled in Firebase`); continue; }
    if (!COMMIT) { report.created.push(`${u.email} -> business ${u.uid} (dry run)`); continue; }
    try {
      const created = await supa('/auth/v1/admin/users', {
        method: 'POST',
        body: {
          email: u.email,
          email_confirm: true, // they already proved it on Firebase; the reset link proves it again
          user_metadata: { display_name: u.displayName || null },
          app_metadata: { business_id: u.uid },
        },
      });
      // GoTrue inserts the user first and writes app_metadata in a later UPDATE,
      // so the on_auth_user_created trigger can't see business_id and creates an
      // empty business keyed by the new user id. Drop that and link the real one.
      const authId = created?.id;
      if (!authId) throw new Error('created, but the response had no user id');
      await db.query(
        `delete from businesses b where b.id = $1 and b.auth_user_id = $1::uuid
           and not exists (select 1 from invoices where business_id = b.id)
           and not exists (select 1 from transactions where business_id = b.id)`,
        [authId],
      );
      await db.query('update businesses set auth_user_id = $1 where id = $2 and auth_user_id is null', [authId, u.uid]);
      const linked = await db.one('select auth_user_id from businesses where id = $1', [u.uid]);
      if (linked?.authUserId !== authId) throw new Error('created, but the business was not linked');
      report.created.push(`${u.email} -> business ${u.uid}`);
      if (SEND_RESET) {
        await supa(`/auth/v1/recover?redirect_to=${encodeURIComponent(REDIRECT)}`, { method: 'POST', body: { email: u.email } });
        report.resetSent.push(u.email);
      }
    } catch (e) {
      report.failed.push(`${u.email}: ${e.message}`);
    }
  }
}

async function logos(report) {
  const rows = await db.query("select id, logo_url from businesses where logo_url is not null and logo_url <> ''");
  for (const b of rows) {
    if (b.logoUrl.startsWith(`${SUPABASE_URL}/storage/`)) continue;
    if (!/^https:\/\/(firebasestorage\.googleapis\.com|storage\.googleapis\.com)\//.test(b.logoUrl)) {
      report.logoSkipped.push(`${b.id}: not a Firebase Storage URL, left as is`);
      continue;
    }
    if (!COMMIT) { report.logos.push(`${b.id} (dry run)`); continue; }
    try {
      const res = await fetch(b.logoUrl);
      if (!res.ok) throw new Error(`download HTTP ${res.status}`);
      const type = res.headers.get('content-type') || 'image/webp';
      if (!type.startsWith('image/')) throw new Error(`not an image (${type})`);
      const path = `${b.id}/logo.${type.split('/')[1].split(/[;+]/)[0] || 'img'}`;
      await supa(`/storage/v1/object/logos/${path}`, {
        method: 'POST', raw: Buffer.from(await res.arrayBuffer()), contentType: type, extra: { 'x-upsert': 'true' },
      });
      const url = `${SUPABASE_URL}/storage/v1/object/public/logos/${path}?v=${Date.now()}`;
      await db.update('businesses', { id: b.id }, { logoUrl: url }, { returning: null });
      report.logos.push(b.id);
    } catch (e) {
      report.logoFailed.push(`${b.id}: ${e.message}`);
    }
  }
}

(async () => {
  const report = { created: [], already: [], skipped: [], failed: [], resetSent: [], logos: [], logoSkipped: [], logoFailed: [] };
  await users(report);
  await logos(report);
  console.log(JSON.stringify({ mode: COMMIT ? 'commit' : 'dry run', ...report }, null, 2));
  await db.pool.end();
  process.exit(report.failed.length || report.logoFailed.length ? 1 : 0);
})().catch((e) => { console.error(`[import:auth] failed: ${e.message}`); process.exit(1); });
