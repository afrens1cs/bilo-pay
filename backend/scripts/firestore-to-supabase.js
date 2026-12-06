// One-off: copies all Firestore data into the Supabase Postgres schema
// (supabase/migrations/*_initial_schema.sql).
//
//   node scripts/firestore-to-supabase.js            # dry run: imports inside a transaction, then ROLLS BACK
//   node scripts/firestore-to-supabase.js --commit   # imports for real (target tables must be empty)
//
// Needs FIREBASE_SERVICE_ACCOUNT_JSON (source, read-only) and DATABASE_URL (target).
// Firestore is only read. Ids are kept, so payment links, Acuemevo references
// and idempotency keys stay valid. Legacy plaintext passkeys on users/{uid} are
// encrypted into business_secrets with the current CREDENTIALS_ENC_KEYS.
// Auth users are linked later (scripts/import-auth-users.js) via businesses.auth_user_id.
//
// Every field that has no column is reported (never silently dropped), as are
// rows skipped because what they point to doesn't exist.

require('dotenv').config({ quiet: true });
const admin = require('firebase-admin');
const { Timestamp, DocumentReference } = require('firebase-admin/firestore');
const { pool, toSnake } = require('../src/config/db');
const { encrypt } = require('../src/lib/secretBox');
const { fromMinor, maskPhone: maskStripePhone } = require('../src/services/stripePayments');

const COMMIT = process.argv.includes('--commit');

admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON)) });
const fs = admin.firestore();

// --- value conversion --------------------------------------------------------
const isTs = (v) => v instanceof Timestamp;
// Deep: Timestamps -> ISO strings (inside jsonb), refs -> paths.
function plain(v) {
  if (isTs(v)) return v.toDate().toISOString();
  if (v instanceof DocumentReference) return v.path;
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  }
  return v;
}
// Top-level column value.
function col(v, type) {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (type === 'timestamp with time zone') {
    if (isTs(v)) return v.toDate();
    if (typeof v === 'number') return new Date(v);           // epoch ms fields
    if (v === 0) return null;
    return new Date(v);
  }
  if (type === 'date') {
    if (isTs(v)) return v.toDate().toISOString().slice(0, 10);
    return String(v).slice(0, 10) || null;
  }
  if (type === 'jsonb') return JSON.stringify(plain(v));
  if (type === 'ARRAY') return v;
  if (v && typeof v === 'object') return JSON.stringify(plain(v));
  return v;
}
const lastSeg = (path) => (path ? String(path).split('/').pop() : null);

// --- report -----------------------------------------------------------------
const report = { rows: {}, unknown: {}, skipped: [], notes: [] };
const unknown = (table, key) => ((report.unknown[table] ||= new Set()).add(key));
const skip = (what, why) => report.skipped.push(`${what}: ${why}`);

// --- writer -------------------------------------------------------------------
let client;
const columns = {};
async function loadColumns() {
  const r = await client.query(`select table_name, column_name, data_type, is_identity
                                from information_schema.columns where table_schema = 'public'`);
  for (const c of r.rows) {
    if (c.is_identity === 'YES') continue;
    (columns[c.table_name] ||= {})[c.column_name] = c.data_type;
  }
}

// row: camelCase object. Unknown keys are reported (or moved into `extraInto` jsonb column).
async function put(table, row, { extraInto = null, ignore = [] } = {}) {
  const cols = columns[table];
  if (!cols) throw new Error(`no table ${table}`);
  const names = [];
  const vals = [];
  const extra = {};
  for (const [k, v] of Object.entries(row)) {
    if (v === undefined || ignore.includes(k)) continue;
    const c = toSnake(k);
    if (!(c in cols)) {
      if (extraInto) extra[k] = v; else unknown(table, k);
      continue;
    }
    names.push(`"${c}"`);
    vals.push(col(v, cols[c]));
  }
  if (extraInto && Object.keys(extra).length) {
    names.push(`"${extraInto}"`);
    vals.push(JSON.stringify(plain(extra)));
  }
  const ph = vals.map((_, i) => `$${i + 1}`).join(', ');
  await client.query('savepoint row');
  try {
    await client.query(`insert into public.${table} (${names.join(', ')}) values (${ph})`, vals);
    await client.query('release savepoint row');
    report.rows[table] = (report.rows[table] || 0) + 1;
    return true;
  } catch (e) {
    await client.query('rollback to savepoint row');
    skip(`${table} ${row.id || ''}`, e.detail || e.message);
    return false;
  }
}

const all = async (ref) => (await ref.get()).docs;

// One collection-group query per subcollection name (each Firestore round trip
// is slow), grouped by parent id. parentCol: the parent's collection name.
const subCache = {};
async function sub(name, parentCol) {
  const key = `${parentCol}/${name}`;
  if (!subCache[key]) {
    const map = new Map();
    for (const d of (await fs.collectionGroup(name).get()).docs) {
      const parent = d.ref.parent.parent;
      if (!parent || parent.parent.id !== parentCol) continue;
      if (!map.has(parent.id)) map.set(parent.id, []);
      map.get(parent.id).push(d);
    }
    subCache[key] = map;
  }
  return (parentId) => subCache[key].get(parentId) || [];
}
const invoiceDocs = new Map();

// --- collections --------------------------------------------------------------
const BUSINESS_DROP = ['uid', 'businessId', 'passkey', 'ownerId'];
const businessIds = new Set();
const invoiceIds = new Set();
const txIds = new Set();
const creditNoteIds = new Set();

async function businesses() {
  for (const d of await all(fs.collection('users'))) {
    const b = d.data();
    const ok = await put('businesses', { id: d.id, ...b }, { ignore: BUSINESS_DROP });
    if (!ok) continue;
    businessIds.add(d.id);
    if (b.passkey) {
      // Legacy plaintext passkey: encrypt it (unless business_secrets already has one).
      const s = await fs.collection('business_secrets').doc(d.id).get();
      if (!s.exists) {
        await put('business_secrets', { businessId: d.id, passkeyEnc: encrypt(String(b.passkey).trim()), updatedAt: new Date() });
        await client.query('update businesses set mpesa_passkey_set = true where id = $1', [d.id]);
        report.notes.push(`encrypted legacy plaintext passkey for business ${d.id}`);
      } else {
        report.notes.push(`business ${d.id}: dropped legacy plaintext passkey (encrypted one already in business_secrets)`);
      }
    }
  }
  for (const d of await all(fs.collection('business_secrets'))) {
    if (!businessIds.has(d.id)) { skip(`business_secrets ${d.id}`, 'no such business'); continue; }
    await put('business_secrets', { businessId: d.id, ...d.data() });
  }
  for (const d of await all(fs.collection('invoice_counters'))) {
    if (!businessIds.has(d.id)) { skip(`invoice_counters ${d.id}`, 'no such business'); continue; }
    const { count, ...rest } = d.data();
    await put('invoice_counters', { businessId: d.id, invoiceCount: count || 0, ...rest });
  }
}

async function customers() {
  const of = await sub('customers', 'users');
  for (const bid of businessIds) {
    for (const d of of(bid)) {
      await put('customers', { businessId: bid, id: d.id, ...d.data() });
    }
  }
}

async function recurring() {
  const of = await sub('recurring', 'users');
  for (const bid of businessIds) {
    for (const d of of(bid)) {
      const { interval = {}, send = {}, lastInvoiceId, businessId: _b, ...r } = d.data();
      await put('recurring_schedules', {
        id: d.id, businessId: bid, ...r,
        intervalUnit: interval.unit, intervalEvery: interval.every,
        sendEmail: send.email !== false, sendSms: send.sms === true,
      });
      if (lastInvoiceId) report._recurringLast = [...(report._recurringLast || []), [d.id, lastInvoiceId]];
    }
  }
}

async function invoices() {
  const docs = await all(fs.collection('invoices'));
  for (const d of docs) {
    const inv = d.data();
    invoiceDocs.set(d.id, inv);
    if (!businessIds.has(inv.businessId)) { skip(`invoice ${d.id} (${inv.invoiceNumber})`, `business ${inv.businessId} not found`); continue; }
    // Invoices can point at a customer the backend never materialised: create a stub
    // (the backend recomputes its totals on the next change).
    if (inv.customerId) {
      await client.query(`insert into customers (business_id, id, name, email, phone) values ($1, $2, $3, $4, $5)
                          on conflict do nothing`, [inv.businessId, inv.customerId, inv.parentName || null, inv.parentEmail || null, inv.parentPhone || null]);
    }
    const { creditNotes, debitNotes, creditsApplied, relatedInvoiceId, ...rest } = inv;
    if (await put('invoices', { id: d.id, ...rest })) invoiceIds.add(d.id);
  }
  // Second pass: references between invoices (debit note -> original).
  for (const d of docs) {
    const rel = d.data().relatedInvoiceId;
    if (rel && invoiceIds.has(d.id)) {
      if (invoiceIds.has(rel)) await client.query('update invoices set related_invoice_id = $1 where id = $2', [rel, d.id]);
      else report.notes.push(`invoice ${d.id}: related invoice ${rel} missing; link dropped`);
    }
  }
  for (const [rid, iid] of report._recurringLast || []) {
    if (invoiceIds.has(iid)) await client.query('update recurring_schedules set last_invoice_id = $1 where id = $2', [iid, rid]);
  }
  delete report._recurringLast;
  const payments = await sub('payments', 'invoices');
  const reminders = await sub('reminders', 'invoices');
  for (const id of invoiceIds) {
    for (const p of payments(id)) await put('invoice_payments', { invoiceId: id, id: p.id, ...p.data() });
    for (const r of reminders(id)) {
      const { businessId, ...rem } = r.data();
      await put('invoice_reminders', { invoiceId: id, id: r.id, businessId: businessId || invoiceDocs.get(id).businessId, ...rem }, { extraInto: 'details' });
    }
  }
}

async function credits() {
  for (const d of await all(fs.collection('credit_notes'))) {
    if (!invoiceIds.has(d.data().invoiceId)) { skip(`credit_note ${d.id}`, `invoice ${d.data().invoiceId} not imported`); continue; }
    if (await put('credit_notes', { id: d.id, ...d.data() })) creditNoteIds.add(d.id);
  }
  for (const d of await all(fs.collection('family_credits'))) {
    const { entries = [], ...f } = d.data();
    if (!businessIds.has(f.businessId)) { skip(`family_credit ${d.id}`, 'no such business'); continue; }
    if (!(await put('family_credits', { id: d.id, ...f }))) continue;
    let i = 0;
    for (const e of entries) {
      if (!creditNoteIds.has(e.creditNoteId)) { skip(`family_credit ${d.id} entry`, `credit note ${e.creditNoteId} missing`); continue; }
      await put('family_credit_entries', { familyCreditId: d.id, position: i++, ...e });
    }
  }
  for (const id of invoiceIds) {
    const inv = invoiceDocs.get(id);
    for (const u of inv.creditsApplied || []) {
      if (!creditNoteIds.has(u.creditNoteId)) { skip(`credit application on ${id}`, `credit note ${u.creditNoteId} missing`); continue; }
      await put('invoice_credit_applications', { invoiceId: id, ...u, createdAt: inv.updatedAt });
    }
  }
}

const C2B_EXTRA = ['transactionId', 'transactionType', 'transactionTime', 'shortCode', 'billRefNumber',
  'invoiceNumber', 'orgAccountBalance', 'thirdPartyTransID', 'firstName', 'middleName', 'lastName'];

async function transactions() {
  const dupes = [];
  const [txOf, refundsOf, importsOf, auditOf] = await Promise.all(
    ['transactions', 'refunds', 'imports', 'audit'].map((n) => sub(n, 'users')));
  for (const bid of businessIds) {
    for (const d of txOf(bid)) {
      const t = d.data();
      const providerData = {};
      for (const k of C2B_EXTRA) if (k in t) { providerData[k] = t[k]; delete t[k]; }
      const { checkoutRequestId, businessId: _b, duplicateOf, invoiceId, ...rest } = t;
      if (invoiceId && !invoiceIds.has(invoiceId)) report.notes.push(`transaction ${d.id}: invoice ${invoiceId} missing; link dropped`);
      const ok = await put('transactions', {
        id: d.id, businessId: bid, ...rest, providerData,
        invoiceId: invoiceId && invoiceIds.has(invoiceId) ? invoiceId : null,
      });
      if (ok) { txIds.add(d.id); if (duplicateOf) dupes.push([d.id, lastSeg(duplicateOf)]); }
    }
    for (const d of refundsOf(bid)) {
      const r = d.data();
      if (!txIds.has(r.paymentId)) { skip(`refund ${d.id}`, `payment ${r.paymentId} missing`); continue; }
      await put('refunds', { id: d.id, businessId: bid, ...r, invoiceId: invoiceIds.has(r.invoiceId) ? r.invoiceId : null });
    }
    for (const d of importsOf(bid)) await put('imports', { id: d.id, businessId: bid, ...d.data() });
    for (const d of auditOf(bid)) {
      const { event, action, actor, target, meta, success, ipHash, timestamp, businessId: _bb, ...details } = d.data();
      await put('audit_log', {
        businessId: bid, event: event || action, actor, target, meta, success, ipHash,
        details: Object.keys(details).length ? details : null, createdAt: timestamp,
      });
    }
  }
  for (const [id, of] of dupes) {
    if (txIds.has(of)) await client.query('update transactions set duplicate_of = $1 where id = $2', [of, id]);
  }
  for (const d of await all(fs.collection('mpesa_receipts'))) {
    const r = d.data();
    const tid = lastSeg(r.path);
    if (!txIds.has(tid)) { skip(`mpesa_receipt ${d.id}`, `transaction ${r.path} missing`); continue; }
    await put('mpesa_receipts', { receiptNumber: d.id, businessId: r.businessId, transactionId: tid, source: r.source, createdAt: r.createdAt }, {});
  }
}

async function integrationsEtc() {
  for (const d of await all(fs.collection('integrations'))) {
    if (!businessIds.has(d.id)) { skip(`integrations ${d.id}`, 'no such business'); continue; }
    const a = d.data().acuemevo || {};
    const row = { businessId: d.id };
    for (const [k, v] of Object.entries(a)) {
      const key = { keyHash: 'acuemevoKeyHash', keyLast4: 'acuemevoKeyLast4', keyCreatedAt: 'acuemevoKeyCreatedAt',
        callbackUrl: 'acuemevoCallbackUrl', callbackUpdatedAt: 'acuemevoCallbackUpdatedAt',
        signingSecret: 'acuemevoSigningSecret', signingRotatedAt: 'acuemevoSigningRotatedAt',
        lastDelivery: 'acuemevoLastDelivery' }[k];
      if (key) row[key] = v; else unknown('integrations', `acuemevo.${k}`);
    }
    for (const k of Object.keys(d.data())) if (k !== 'acuemevo') unknown('integrations', k);
    await put('integrations', row);
  }
  for (const d of await all(fs.collection('integration_keys'))) await put('integration_keys', { keyHash: d.id, ...d.data() });
  for (const d of await all(fs.collection('webhook_outbox'))) await put('webhook_outbox', { id: d.id, ...d.data() });
  for (const d of await all(fs.collection('qb_sync_queue'))) await put('qb_sync_queue', { id: d.id, ...d.data() });
  for (const d of await all(fs.collection('quickbooks_tokens'))) await put('quickbooks_tokens', { businessId: d.id, ...d.data() });
  for (const d of await all(fs.collection('ghl_oauth_tokens'))) await put('ghl_oauth_tokens', { ...d.data(), locationId: d.id });
  for (const d of await all(fs.collection('sms_usage'))) await put('sms_usage', d.data());
  for (const d of await all(fs.collection('sms_optouts'))) await put('sms_optouts', { phoneHash: d.id, ...d.data() });
  // Stripe payments live in transactions (source 'stripe'); amounts there are
  // whole units, Stripe's are minor units.
  for (const d of await all(fs.collection('stripe_transactions'))) {
    const s = d.data();
    if (!businessIds.has(s.businessId)) { skip(`stripe_transaction ${d.id}`, `business ${s.businessId} missing`); continue; }
    const ok = s.status === 'succeeded';
    await put('transactions', {
      id: d.id, businessId: s.businessId, source: 'stripe',
      status: ok ? 'success' : (s.status === 'failed' || s.status === 'canceled' ? 'failed' : 'pending'),
      amount: fromMinor(s.amount, s.currency), paidAmount: ok ? fromMinor(s.amount, s.currency) : null,
      currency: String(s.currency || 'kes').toUpperCase(), phone: maskStripePhone(s.customerPhone),
      customerEmail: s.customerEmail || null, accountRef: s.description || null,
      ghlLocationId: s.ghlLocationId || null, ghlContactId: s.ghlContactId || null,
      receiptNumber: ok ? d.id : null, confirmedBy: ok ? 'stripe' : null,
      providerData: { stripeAccountId: s.stripeAccountId || null, amountMinor: Number(s.amount) },
      completedAt: s.completedAt || null, createdAt: s.createdAt, updatedAt: s.updatedAt || s.createdAt,
    }, {});
  }
  for (const d of await all(fs.collection('security_events'))) await put('security_events', d.data());
  for (const d of await all(fs.collection('mpesa_audit_log'))) {
    const { event, success, timestamp, businessId, ...details } = d.data();
    await put('audit_log', { businessId: businessIds.has(businessId) ? businessId : null, event, success, details, createdAt: timestamp });
  }
  for (const d of await all(fs.collection('reconciliation_reports'))) {
    const { savedAt, ...r } = d.data();
    await put('reconciliation_reports', { date: d.id, report: r, ok: !!r.ok, savedAt });
  }
}

// Collections intentionally not copied.
const NOT_COPIED = {
  checkout_index: 'replaced by transactions.id being the CheckoutRequestID (globally unique)',
  rate_limits: 'short-lived counters (10 min window)',
  _migrations: 'Firestore data-migration bookkeeping; schema now lives in supabase/migrations',
  businesses: 'legacy collection, not used by the code',
  mpesa_transactions: 'legacy collection, not used by the code',
};
const HANDLED = new Set(['users', 'business_secrets', 'invoice_counters', 'invoices', 'credit_notes', 'family_credits',
  'mpesa_receipts', 'integrations', 'integration_keys', 'webhook_outbox', 'qb_sync_queue', 'quickbooks_tokens',
  'ghl_oauth_tokens', 'sms_usage', 'sms_optouts', 'stripe_transactions', 'security_events', 'mpesa_audit_log',
  'reconciliation_reports', ...Object.keys(NOT_COPIED)]);

(async () => {
  client = await pool.connect();
  await client.query('begin');
  await loadColumns();
  const existing = await client.query('select count(*)::int n from businesses');
  if (existing.rows[0].n && COMMIT) throw new Error('target already has businesses; refusing to import twice');

  const top = (await fs.listCollections()).map((c) => c.id);
  for (const c of top) if (!HANDLED.has(c)) report.notes.push(`UNHANDLED collection ${c} (not copied)`);
  for (const [c, why] of Object.entries(NOT_COPIED)) if (top.includes(c)) report.notes.push(`not copied: ${c} — ${why}`);

  console.log('[import] businesses…');
  await businesses();
  console.log('[import] customers…');
  await customers();
  console.log('[import] recurring…');
  await recurring();
  console.log('[import] invoices…');
  await invoices();
  console.log('[import] credits…');
  await credits();
  console.log('[import] transactions…');
  await transactions();
  console.log('[import] integrationsEtc…');
  await integrationsEtc();

  // Consistency: every invoice's amount_paid should equal its ledger sum.
  const mism = await client.query(`select i.id, i.invoice_number, i.amount_paid, coalesce(sum(p.amount), 0) ledger
      from invoices i left join invoice_payments p on p.invoice_id = i.id
      group by i.id having i.amount_paid <> coalesce(sum(p.amount), 0)`);
  for (const m of mism.rows) report.notes.push(`check: ${m.invoice_number} amount_paid ${m.amount_paid} vs ledger ${m.ledger} (as in Firestore)`);

  await client.query(COMMIT ? 'commit' : 'rollback');

  console.log(`\n${COMMIT ? 'IMPORTED' : 'DRY RUN (rolled back)'} — rows per table:`);
  for (const [t, n] of Object.entries(report.rows).sort()) console.log(`  ${t.padEnd(28)} ${n}`);
  console.log('\nFields with no column (not copied):');
  const u = Object.entries(report.unknown);
  if (!u.length) console.log('  none');
  for (const [t, s] of u) console.log(`  ${t}: ${[...s].join(', ')}`);
  console.log(`\nSkipped rows (${report.skipped.length}):`);
  for (const s of report.skipped) console.log(`  ${s}`);
  console.log('\nNotes:');
  for (const n of report.notes) console.log(`  ${n}`);
  client.release();
  await pool.end();
  process.exit(0);
})().catch(async (e) => {
  console.error(`[import] failed: ${e.stack || e.message}`);
  try { await client?.query('rollback'); } catch { /* ignore */ }
  process.exit(1);
});
