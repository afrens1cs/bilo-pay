// Security-rules tests for firestore.rules, run against the Firestore emulator
// (npm run test:integration). They act as the dashboard would: a signed-in
// school ("dck"), another school ("other"), and a signed-out visitor.
const { test, before, after, beforeEach } = require('node:test');
const fs = require('fs');
const path = require('path');
const {
  initializeTestEnvironment, assertSucceeds, assertFails,
} = require('@firebase/rules-unit-testing');
const {
  doc, getDoc, setDoc, updateDoc, deleteDoc, addDoc, collection, serverTimestamp,
} = require('firebase/firestore');

if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Run via npm run test:integration');
const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');

let env;
before(async () => {
  env = await initializeTestEnvironment({
    projectId: process.env.GCLOUD_PROJECT || 'demo-bilohub',
    firestore: { host, port: Number(port), rules: fs.readFileSync(path.join(__dirname, '../../../firestore.rules'), 'utf8') },
  });
});
after(async () => { await env?.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const a = ctx.firestore();
    await setDoc(doc(a, 'users/dck'), { uid: 'dck', name: 'Dance Centre Kenya', isActive: true, shortcode: '123456', passkey: 'pk', accountType: 'paybill' });
    await setDoc(doc(a, 'users/newbie'), { uid: 'newbie', displayName: 'New School', email: 'n@x.co', businessId: null });
    await setDoc(doc(a, 'users/suspended'), { uid: 'suspended', name: 'S', isActive: false });
    await setDoc(doc(a, 'users/dck/transactions/ws_CO_1'), { status: 'success', amount: 100 });
    await setDoc(doc(a, 'users/dck/audit/a1'), { event: 'payment_success' });
    await setDoc(doc(a, 'invoices/inv1'), { businessId: 'dck', amountDue: 100, amountPaid: 0 });
    await setDoc(doc(a, 'invoices/inv1/payments/R1'), { amount: 100 });
    await setDoc(doc(a, 'integration_keys/abc'), { businessId: 'dck' });
    await setDoc(doc(a, 'invoice_counters/dck'), { count: 7 });
    await setDoc(doc(a, 'users/dck/customers/c1'), { name: 'Jane', outstanding: 100 });
    await setDoc(doc(a, 'users/dck/recurring/s1'), { active: true, nextRunDate: '2026-12-01' });
    await setDoc(doc(a, 'invoices/inv1/reminders/due_email'), { status: 'sent' });
    await setDoc(doc(a, 'users/dck/refunds/rf1'), { amount: 100, status: 'completed' });
  });
});

const as = (uid) => env.authenticatedContext(uid).firestore();
const anon = () => env.unauthenticatedContext().firestore();

// ── Profile: create (signup) ────────────────────────────────────────────────
test('signup: a bare profile for yourself is allowed', async () => {
  await assertSucceeds(setDoc(doc(as('fresh'), 'users/fresh'), {
    uid: 'fresh', displayName: 'Fresh', email: 'f@x.co', businessId: null, createdAt: serverTimestamp(),
  }));
});

test('signup: cannot pre-activate or add payment settings, or create for someone else', async () => {
  await assertFails(setDoc(doc(as('fresh'), 'users/fresh'), { uid: 'fresh', isActive: true }));
  await assertFails(setDoc(doc(as('fresh'), 'users/fresh'), { uid: 'fresh', shortcode: '1' }));
  await assertFails(setDoc(doc(as('fresh'), 'users/fresh'), { uid: 'someone-else' }));
  await assertFails(setDoc(doc(as('fresh'), 'users/victim'), { uid: 'victim' }));
});

// ── Profile: update ─────────────────────────────────────────────────────────
test('onboarding: first activation is allowed (credentials are saved by the backend)', async () => {
  await assertSucceeds(updateDoc(doc(as('newbie'), 'users/newbie'), {
    name: 'New School', address: null, phone: '0712', email: 'n@x.co', replyToEmail: 'n@x.co', kraPin: null,
    ghlLocationId: null, isActive: true, updatedAt: serverTimestamp(),
  }));
});

test('M-Pesa credentials cannot be written from the dashboard (backend-only, encrypted)', async () => {
  const d = doc(as('dck'), 'users/dck');
  for (const f of [{ passkey: 'new' }, { shortcode: '111111' }, { accountType: 'till' }, { accountNumber: 'ACC' }]) {
    await assertFails(updateDoc(d, f));
  }
});

test('business_secrets is unreadable and unwritable from the dashboard', async () => {
  await assertFails(getDoc(doc(as('dck'), 'business_secrets/dck')));
  await assertFails(setDoc(doc(as('dck'), 'business_secrets/dck'), { passkeyEnc: 'x' }));
});

test('settings pages: every field the dashboard saves is allowed', async () => {
  const d = doc(as('dck'), 'users/dck');
  await assertSucceeds(updateDoc(d, { name: 'DCK', country: 'KE', state: 'Nairobi', city: 'Nairobi', zip: '00100', website: 'https://dck.co.ke', kraPin: 'P0', logoUrl: 'https://x/logo.webp', invoiceLayout: 'modern', updatedAt: serverTimestamp() }));
  await assertSucceeds(updateDoc(d, { emailFromName: 'DCK Accounts', replyToEmail: 'a@dck.co.ke', email: 'a@dck.co.ke' }));
  await assertSucceeds(updateDoc(d, { allowPartialPayments: true, minimumPartialPayment: 500 }));
  await assertSucceeds(updateDoc(d, { cardPaymentsEnabled: true }));
  // Re-running onboarding with isActive unchanged is fine.
  await assertSucceeds(updateDoc(d, { isActive: true, name: 'DCK again' }));
});

test('cannot write fields outside the allowlist', async () => {
  const d = doc(as('dck'), 'users/dck');
  // Reminder rules now go through PUT /api/business/reminders (validated + audited).
  for (const f of [{ reminders: [{ id: 'r1', days: 3, when: 'before', enabled: true }] }, { stripeAccountId: 'acct_x' }, { suspended: false }, { plan: 'free' }, { uid: 'other' }, { businessId: 'other' }]) {
    await assertFails(updateDoc(d, f));
  }
});

test('isActive: a suspended school cannot re-activate itself; an active one cannot toggle it', async () => {
  await assertFails(updateDoc(doc(as('suspended'), 'users/suspended'), { isActive: true }));
  await assertFails(updateDoc(doc(as('dck'), 'users/dck'), { isActive: false }));
  await assertFails(updateDoc(doc(as('newbie'), 'users/newbie'), { isActive: false }));
});

test('type checks on payment settings', async () => {
  const d = doc(as('dck'), 'users/dck');
  await assertFails(updateDoc(d, { cardPaymentsEnabled: 'yes' }));
  await assertFails(updateDoc(d, { allowPartialPayments: 1 }));
  await assertFails(updateDoc(d, { minimumPartialPayment: -1 }));
});

test('other schools and visitors cannot read or write a profile; nobody deletes it', async () => {
  await assertSucceeds(getDoc(doc(as('dck'), 'users/dck')));
  await assertFails(getDoc(doc(as('other'), 'users/dck')));
  await assertFails(getDoc(doc(anon(), 'users/dck')));
  await assertFails(updateDoc(doc(as('other'), 'users/dck'), { name: 'pwned' }));
  await assertFails(deleteDoc(doc(as('dck'), 'users/dck')));
});

// ── Phase 2: customers, recurring schedules, reminder log ────────────────────
test('customers, recurring schedules and reminder log: owner reads, nobody writes', async () => {
  await assertSucceeds(getDoc(doc(as('dck'), 'users/dck/customers/c1')));
  await assertSucceeds(getDoc(doc(as('dck'), 'users/dck/recurring/s1')));
  await assertSucceeds(getDoc(doc(as('dck'), 'invoices/inv1/reminders/due_email')));
  await assertFails(getDoc(doc(as('other'), 'users/dck/customers/c1')));
  await assertFails(getDoc(doc(as('other'), 'invoices/inv1/reminders/due_email')));
  await assertFails(updateDoc(doc(as('dck'), 'users/dck/customers/c1'), { outstanding: 0 }));
  await assertFails(setDoc(doc(as('dck'), 'users/dck/recurring/s2'), { active: true }));
  await assertFails(setDoc(doc(as('dck'), 'invoices/inv1/reminders/x'), { status: 'sent' }));
  await assertFails(getDoc(doc(as('dck'), 'sms_usage/dck_2026-11')));
});

test('refunds: owner reads, nobody writes from the browser', async () => {
  await assertSucceeds(getDoc(doc(as('dck'), 'users/dck/refunds/rf1')));
  await assertFails(getDoc(doc(as('other'), 'users/dck/refunds/rf1')));
  await assertFails(setDoc(doc(as('dck'), 'users/dck/refunds/rf2'), { amount: 1, status: 'completed' }));
  await assertFails(updateDoc(doc(as('dck'), 'users/dck/refunds/rf1'), { status: 'cancelled' }));
});

// ── Payment history ─────────────────────────────────────────────────────────
test('transactions and audit: owner can read, nobody can write from the browser', async () => {
  await assertSucceeds(getDoc(doc(as('dck'), 'users/dck/transactions/ws_CO_1')));
  await assertSucceeds(getDoc(doc(as('dck'), 'users/dck/audit/a1')));
  await assertFails(getDoc(doc(as('other'), 'users/dck/transactions/ws_CO_1')));
  await assertFails(setDoc(doc(as('dck'), 'users/dck/transactions/fake'), { status: 'success', amount: 1000000 }));
  await assertFails(updateDoc(doc(as('dck'), 'users/dck/transactions/ws_CO_1'), { status: 'failed' }));
  await assertFails(addDoc(collection(as('dck'), 'users/dck/audit'), { event: 'payment_success' }));
  await assertFails(deleteDoc(doc(as('dck'), 'users/dck/audit/a1')));
});

test('invoices and their payment ledger: owner reads, nobody writes', async () => {
  await assertSucceeds(getDoc(doc(as('dck'), 'invoices/inv1')));
  await assertSucceeds(getDoc(doc(as('dck'), 'invoices/inv1/payments/R1')));
  await assertFails(getDoc(doc(as('other'), 'invoices/inv1')));
  await assertFails(getDoc(doc(as('other'), 'invoices/inv1/payments/R1')));
  await assertFails(updateDoc(doc(as('dck'), 'invoices/inv1'), { amountPaid: 100, status: 'paid' }));
  await assertFails(setDoc(doc(as('dck'), 'invoices/inv1/payments/FAKE'), { amount: 100 }));
  await assertFails(setDoc(doc(as('dck'), 'invoices/new'), { businessId: 'dck' }));
});

test('backend-only collections are closed to everyone', async () => {
  await assertFails(getDoc(doc(as('dck'), 'integration_keys/abc')));
  await assertFails(getDoc(doc(as('dck'), 'invoice_counters/dck')));
  await assertFails(setDoc(doc(as('dck'), 'invoice_counters/dck'), { count: 0 }));
  await assertFails(getDoc(doc(as('dck'), 'quickbooks_tokens/dck')));
});
