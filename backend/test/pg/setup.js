// Shared setup for the PostgreSQL integration tests (npm run test:pg).
// Require it FIRST in every test/pg file: it points the data layer at the
// throwaway database and stubs every outside service BEFORE the modules that
// destructure them are loaded. Nothing leaves the machine.

const crypto = require('crypto');

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('Run via `npm run test:pg` (TEST_DATABASE_URL unset)');
const host = new URL(url).hostname;
if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host) && process.env.ALLOW_REMOTE_TEST_DB !== '1') {
  // These tests TRUNCATE every table. Never point them at Supabase.
  throw new Error(`Refusing to run destructive tests against non-local database host "${host}"`);
}

// Test-only environment (no .env is loaded: only server.js calls dotenv).
Object.assign(process.env, {
  DATABASE_URL: url,
  APP_ENV: 'test',
  DARAJA_ENV: 'sandbox',
  DARAJA_CONSUMER_KEY: 'test', DARAJA_CONSUMER_SECRET: 'test',
  DARAJA_SHORTCODE: '174379', DARAJA_PASSKEY: 'test',
  DARAJA_CALLBACK_URL: 'https://callback.test/api/mpesa/callback',
  MPESA_CALLBACK_TOKEN: 'test-callback-token-0123456789abcdef',
  MPESA_IP_CHECK: 'off',
  CREDENTIALS_ENC_KEYS: `t1:${crypto.randomBytes(32).toString('base64')}`,
  APP_BASE_URL: 'http://localhost:3001',
});
for (const k of ['BREVO_API_KEY', 'GMAIL_USER', 'GMAIL_APP_PASSWORD', 'GHL_PRIVATE_INTEGRATION_TOKEN', 'SENTRY_DSN', 'DARAJA_GHL_WORKFLOW_ID']) {
  delete process.env[k];
}

// --- stubs: record what would have gone out -------------------------------
const calls = { emails: [], qb: [], ghlInvoice: [], ghlContact: [], kicks: [], pushes: [] };
let queryAnswer = () => ({ ResultCode: '0', ResultDesc: 'The service request is processed successfully.' });

const email = require('../../src/services/email');
email.sendReceiptEmail = async (a) => { calls.emails.push({ kind: 'invoice', to: a.to, receipt: a.receiptNumber }); };
email.sendPaymentReceiptEmail = async (a) => { calls.emails.push({ kind: 'payment', to: a.to, receipt: a.receiptNumber, studentName: a.studentName || null }); };
require('../../src/services/qbSync').syncQB = async (op, a) => { calls.qb.push({ op, receipt: a.receiptNumber }); };
require('../../src/services/ghlOAuth').markInvoicePaid = async (a) => { calls.ghlInvoice.push(a); };
const ghl = require('../../src/services/ghl');
ghl.findOrCreateContact = async (a) => { calls.ghlContact.push(a); return 'contact_1'; };
ghl.updateContactPayment = async () => {};
ghl.createContactNote = async () => {};
ghl.triggerGHLWorkflow = async () => {};
require('../../src/services/webhookOutbox').kick = (id) => { calls.kicks.push(id); };

const daraja = require('../../src/services/daraja');
daraja.querySTKStatus = async () => queryAnswer();
daraja.initiateSTKPush = async (args) => {
  const id = `ws_CO_RETRY_${calls.pushes.length + 1}`;
  calls.pushes.push(args);
  await db.insert('transactions', {
    id, businessId: args.businessId, status: 'pending', source: 'stk_push', amount: args.amount,
    merchantRequestId: `mr_${id}`, invoiceId: args.invoiceId || null,
    retryOf: args.retry?.retryOf || null, attempt: args.retry?.attempt || 1,
    rootCheckoutId: args.retry?.rootCheckoutId || id,
    studentName: args.studentName || null, customerName: args.customerName || null, customerEmail: args.customerEmail || null,
  }, { returning: null });
  return { success: true, checkoutRequestId: id };
};

const db = require('../../src/config/db');
const { encrypt } = require('../../src/lib/secretBox');

const BIZ = 'biz1';

async function reset() {
  const tables = await db.query(`select tablename from pg_tables where schemaname = 'public'`);
  await db.query(`truncate ${tables.map((t) => `public."${t.tablename}"`).join(', ')} restart identity cascade`);
  for (const k of Object.keys(calls)) calls[k].length = 0;
  queryAnswer = () => ({ ResultCode: '0', ResultDesc: 'The service request is processed successfully.' });
  await db.insert('businesses', {
    id: BIZ, name: 'Test School', isActive: true, shortcode: '174379', accountType: 'paybill',
    accountNumber: 'DCK', allowPartialPayments: true,
  }, { returning: null });
}

let invoiceSeq = 0;
async function makeInvoice(fields = {}) {
  invoiceSeq += 1;
  return db.insert('invoices', {
    invoiceNumber: `BH-2026-${String(invoiceSeq).padStart(4, '0')}`, businessId: BIZ,
    totalAmount: 1000, amountDue: 1000, amountPaid: 0, status: 'sent', parentEmail: 'parent@example.test', ...fields,
  });
}

async function makeStk(id, fields = {}) {
  return db.insert('transactions', {
    id, businessId: BIZ, status: 'pending', source: 'stk_push', amount: 1000,
    merchantRequestId: `mr_${id}`, phone: '********5678', phoneEnc: encrypt('254712345678'),
    attempt: 1, rootCheckoutId: id, ...fields,
  });
}

const getTx = (id) => db.one('select * from transactions where id = $1', [id]);
const getInvoice = (id) => db.one('select * from invoices where id = $1', [id]);
const ledger = (invoiceId) => db.query('select * from invoice_payments where invoice_id = $1 order by created_at', [invoiceId]);

module.exports = {
  db, BIZ, calls, reset, makeInvoice, makeStk, getTx, getInvoice, ledger,
  setQueryAnswer: (fn) => { queryAnswer = fn; },
  TOKEN: process.env.MPESA_CALLBACK_TOKEN,
};
