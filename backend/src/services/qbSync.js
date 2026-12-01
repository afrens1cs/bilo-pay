// QuickBooks sync with retries.
//
// Every QB write goes through syncQB(op, args): it runs immediately, and if QB
// fails (down, token hiccup, conflict) the job is saved to the
// `qb_sync_queue` table and retried with backoff by processQBQueue() (cron, every 5
// min). Businesses that never connected QB are skipped, not queued.
//
// Jobs re-read the invoice when they run, so a retry always syncs the latest
// state. Job ids are deterministic (one pending job per invoice/op) and creates
// carry an Intuit `requestid`, so retries never create duplicates in QB.

const db = require('../config/db');
const {
  createQBInvoice, updateQBInvoice, voidQBInvoice, recordInvoicePayment,
  createQBCreditMemo, applyQBCreditMemo, createQBRefundReceipt,
} = require('./quickbooks');
const { allocateLines } = require('./adjustments');

const MAX_TRIES   = 10;
const BASE_DELAY  = 60_000;            // 1 min, doubling…
const MAX_DELAY   = 6 * 60 * 60_000;   // …capped at 6 h
const LEASE_MS    = 10 * 60_000;       // a claimed job is hidden from other runs this long

function isNotConnected(err) {
  return /has not connected QuickBooks|No QB token|QB_CLIENT_ID/.test(err?.message || '');
}

function errText(err) {
  const fault = err?.response?.data?.Fault?.Error?.[0];
  return fault ? `${fault.Message}: ${fault.Detail}` : (err?.message || String(err));
}

const loadInvoice = (invoiceId) => db.one('select * from invoices where id = $1', [invoiceId]);
const loadCreditNote = (id) => db.one('select * from credit_notes where id = $1', [id]);

// Rows a synced payment can be marked on, and their key columns.
const MARKABLE = { invoice_payments: ['invoiceId', 'id'], transactions: ['id'], invoices: ['id'] };

// Where to record a payment's QB id: args.mark = { table, ...key }. Jobs queued
// while the data was in Firestore carry `markPath` (a document path) instead.
function markTarget({ mark, markPath }) {
  if (mark) return mark;
  const p = String(markPath || '').split('/');
  if (p[0] === 'invoices' && p.length === 2) return { table: 'invoices', id: p[1] };
  if (p[0] === 'invoices' && p[2] === 'payments' && p.length === 4) return { table: 'invoice_payments', invoiceId: p[1], id: p[3] };
  if (p[0] === 'users' && p[2] === 'transactions' && p.length === 4) return { table: 'transactions', id: p[3] };
  return null;
}

async function markSynced(target, qbPaymentId) {
  const { table, ...where } = target;
  const keys = MARKABLE[table];
  if (!keys || keys.some((k) => !where[k]) || Object.keys(where).length !== keys.length) {
    throw new Error(`invalid mark target ${JSON.stringify(target)}`);
  }
  const row = await db.update(table, where, { qbPaymentId, qbSyncedAt: db.NOW }, { returning: '1 as ok' });
  if (!row) throw new Error(`no ${table} row ${JSON.stringify(where)}`);
}

// Creates the QB invoice if it doesn't exist yet; returns its QB id.
async function ensureQBInvoice(inv) {
  if (inv.qbInvoiceId) return inv.qbInvoiceId;
  const qbInvoiceId = await createQBInvoice({
    businessId:    inv.businessId,
    email:         inv.parentEmail,
    name:          inv.parentName || null,
    lineItems:     inv.lineItems || [],
    currency:      inv.currency || 'KES',
    invoiceNumber: inv.invoiceNumber,
    dueDate:       inv.dueDate || null,
    requestId:     `inv_${inv.id}`,
  });
  await db.update('invoices', { id: inv.id }, { qbInvoiceId }, { returning: null });
  console.log(`[QB] invoice ${qbInvoiceId} linked to ${inv.invoiceNumber}`);
  return qbInvoiceId;
}

const OPS = {
  // args: { invoiceId }
  async create({ invoiceId }) {
    const inv = await loadInvoice(invoiceId);
    if (!inv || !inv.parentEmail) return; // deleted meanwhile, or nothing to bill
    await ensureQBInvoice(inv);
  },

  // args: { invoiceId } — pushes the invoice's current lines/customer/due date.
  async update({ invoiceId }) {
    const inv = await loadInvoice(invoiceId);
    if (!inv || !inv.parentEmail) return;
    if (!inv.qbInvoiceId) {
      // Already (part-)paid without a QB invoice → the payment was booked on its
      // own; creating an open invoice now would double-count. Leave it.
      if (Number(inv.amountPaid) > 0) return;
      // If the first create is still in flight, its requestid makes this return
      // that (older) invoice — so push the latest lines below either way.
      inv.qbInvoiceId = await ensureQBInvoice(inv);
    }
    await updateQBInvoice({
      businessId:  inv.businessId,
      qbInvoiceId: inv.qbInvoiceId,
      lineItems:   inv.lineItems || [],
      dueDate:     inv.dueDate || null,
      email:       inv.parentEmail,
      name:        inv.parentName || null,
    });
  },

  // args: { businessId, qbInvoiceId }
  async void({ businessId, qbInvoiceId }) {
    await voidQBInvoice({ businessId, qbInvoiceId });
  },

  // args: { creditNoteId } — books a credit note. Each step saves its QB id, so a
  // retry resumes where it stopped:
  //   1. Credit Memo — for the whole credit, or (refund) just the part applied
  //   2. apply the memo to the invoice for the unpaid part it clears
  //   3. (refund) Refund Receipt for the part paid back to the parent
  // With 'credit', the unapplied rest of the memo stays on the customer in QB
  // and is applied later by the `applyCredit` op.
  async creditNote({ creditNoteId }) {
    const cn  = await loadCreditNote(creditNoteId);
    const save = (fields) => db.update('credit_notes', { id: creditNoteId }, fields, { returning: null });
    if (!cn || !cn.parentEmail) return;
    const inv = await loadInvoice(cn.invoiceId);
    if (!inv) return;
    const qbInvoiceId = await ensureQBInvoice(inv);
    const refund   = cn.excessTreatment === 'refund' ? cn.excess : 0;
    const memoAmt  = cn.amount - refund;
    const note     = `BiloPay ${cn.creditNoteNumber} on ${cn.invoiceNumber}${cn.reason ? ` — ${cn.reason}` : ''}`;
    const customer = { businessId: cn.businessId, email: inv.parentEmail, name: inv.parentName || null, currency: cn.currency };

    if (memoAmt > 0 && !cn.qbCreditMemoId) {
      cn.qbCreditMemoId = await createQBCreditMemo({
        ...customer,
        lineItems: refund ? allocateLines(inv.lineItems, memoAmt) : cn.lineItems,
        docNumber: cn.creditNoteNumber, note, requestId: `cn_${creditNoteId}`,
      });
      await save({ qbCreditMemoId: cn.qbCreditMemoId });
    }
    if (cn.applied > 0 && !cn.qbApplicationId) {
      cn.qbApplicationId = await applyQBCreditMemo({
        businessId: cn.businessId, qbInvoiceId, qbCreditMemoId: cn.qbCreditMemoId,
        amount: cn.applied, note, requestId: `cnapl_${creditNoteId}`,
      }) || 'auto';
      await save({ qbApplicationId: cn.qbApplicationId });
    }
    if (refund > 0 && !cn.qbRefundReceiptId) {
      cn.qbRefundReceiptId = await createQBRefundReceipt({
        ...customer,
        lineItems: allocateLines(inv.lineItems, refund),
        docNumber: `${cn.creditNoteNumber}-R`, note: `Refund: ${note}`, requestId: `rf_${creditNoteId}`,
      });
      await save({ qbRefundReceiptId: cn.qbRefundReceiptId });
    }
  },

  // args: { invoiceId } — applies the family credit used on this invoice to its
  // QB invoice (links the source credit memos). Waits for those memos to exist.
  async applyCredit({ invoiceId }) {
    const inv = await loadInvoice(invoiceId);
    if (!inv || !inv.parentEmail) return;
    const uses = await db.query(
      'select * from invoice_credit_applications where invoice_id = $1 and qb_payment_id is null order by id', [invoiceId]);
    if (!uses.length) return;
    const qbInvoiceId = await ensureQBInvoice(inv);
    for (const use of uses) {
      const cn = await loadCreditNote(use.creditNoteId);
      if (!cn?.qbCreditMemoId) throw new Error(`Credit memo for ${use.creditNoteNumber} not in QuickBooks yet`);
      const qbPaymentId = await applyQBCreditMemo({
        businessId: inv.businessId, qbInvoiceId, qbCreditMemoId: cn.qbCreditMemoId, amount: use.amount,
        note: `Family credit ${use.creditNoteNumber} applied to ${inv.invoiceNumber}`,
        requestId: `crapl_${invoiceId}_${use.creditNoteId}`,
      }) || 'auto'; // 'auto' = QB had already applied it
      await db.update('invoice_credit_applications', { id: use.id }, { qbPaymentId: String(qbPaymentId) }, { returning: null });
    }
  },

  // args: { businessId, invoiceId?, email, name, amount, currency, receiptNumber,
  //         paymentMethod, lineItems?, mark? }
  // With an invoice: make sure QB has it, then apply the payment to it.
  // Without: book a Sales Receipt.
  async payment(args) {
    const inv = args.invoiceId ? await loadInvoice(args.invoiceId) : null;
    const qbInvoiceId = inv?.parentEmail ? await ensureQBInvoice(inv) : null;
    // Against an invoice, the payment must sit on the invoice's customer (the
    // payer may have typed a different email on the pay page).
    const qbId = await recordInvoicePayment({
      businessId:    args.businessId,
      email:         qbInvoiceId ? inv.parentEmail : args.email,
      name:          qbInvoiceId ? inv.parentName || null : args.name || null,
      amount:        args.amount,
      currency:      args.currency || 'KES',
      receiptNumber: args.receiptNumber,
      qbInvoiceId,
      lineItems:     inv?.lineItems || args.lineItems || [{ description: 'Dance Class', amount: args.amount }],
      invoiceNumber: inv?.invoiceNumber || null,
      paymentMethod: args.paymentMethod || 'M-Pesa',
      requestId:     `pay_${args.receiptNumber}`,
    });
    // Record that this payment is in QuickBooks (the ledger entry, or the
    // transaction for payments without an invoice). The QB catch-up tool
    // skips anything marked here.
    const target = markTarget(args);
    if (target) {
      try {
        await markSynced(target, String(qbId ?? ''));
      } catch (e) {
        console.error(`[QBSync] Booked ${args.receiptNumber} (QB ${qbId}) but could not mark it synced: ${e.message}`);
      }
    }
  },
};

function jobId(op, args) {
  if (op === 'payment') return `payment_${args.receiptNumber}`;
  if (op === 'void')    return `void_${args.businessId}_${args.qbInvoiceId}`;
  if (op === 'creditNote') return `creditNote_${args.creditNoteId}`;
  return `${op}_${args.invoiceId}`;
}

// Run now; on failure queue for retry. Never throws — QB is non-fatal.
async function syncQB(op, args) {
  try {
    await OPS[op](args);
    return true;
  } catch (err) {
    if (isNotConnected(err)) return false;
    const id = jobId(op, args);
    console.error(`[QBSync] ${op} failed — queued ${id} for retry: ${errText(err)}`);
    try {
      // Same id = same job: a newer failure replaces the older entry.
      await db.insert('qb_sync_queue', {
        id, op, args: db.json(args),
        businessId:    args.businessId || null,
        status:        'pending',
        attempts:      1,
        lastError:     errText(err),
        nextAttemptAt: new Date(Date.now() + BASE_DELAY),
        createdAt:     db.NOW,
      }, { onConflict: 'id', returning: null });
    } catch (qErr) {
      console.error(`[QBSync] Could not queue ${id}: ${qErr.message}`);
    }
    return false;
  }
}

let running = false;

async function processQBQueue() {
  if (running) return;
  running = true;
  try {
    // Claim the due jobs: pushing next_attempt_at out is a lease, so another
    // instance running this cron at the same time skips them.
    const due = await db.query(
      `update qb_sync_queue set next_attempt_at = now() + $1 * interval '1 millisecond'
        where id in (select id from qb_sync_queue where status = 'pending' and next_attempt_at <= now()
                     order by next_attempt_at limit 100 for update skip locked)
        returning *`, [LEASE_MS]);

    for (const job of due) {
      const save = (fields) => db.update('qb_sync_queue', { id: job.id }, fields, { returning: null });
      try {
        await OPS[job.op](job.args);
        await save({ status: 'done' });
        console.log(`[QBSync] Retry succeeded: ${job.id} (attempt ${job.attempts + 1})`);
      } catch (err) {
        const attempts = job.attempts + 1;
        const giveUp   = attempts >= MAX_TRIES || isNotConnected(err);
        await save({
          status:        giveUp ? 'failed' : 'pending',
          attempts,
          lastError:     errText(err),
          nextAttemptAt: new Date(Date.now() + Math.min(BASE_DELAY * 2 ** attempts, MAX_DELAY)),
        });
        console.error(`[QBSync] Retry ${attempts} failed for ${job.id}${giveUp ? ' — giving up' : ''}: ${errText(err)}`);
      }
    }
  } catch (err) {
    console.error(`[QBSync] Queue run failed: ${err.message}`);
  } finally {
    running = false;
  }
}

// Runs one op directly (no queueing) — used by the catch-up tool, which
// reports failures itself and is safe to re-run.
async function runQBOp(op, args) { return OPS[op](args); }

module.exports = { syncQB, processQBQueue, runQBOp, isNotConnected, errText };
