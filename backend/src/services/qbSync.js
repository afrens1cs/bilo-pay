// QuickBooks sync with retries.
//
// Every QB write goes through syncQB(op, args): it runs immediately, and if QB
// fails (down, token hiccup, conflict) the job is saved to Firestore
// `qb_sync_queue` and retried with backoff by processQBQueue() (cron, every 5
// min). Businesses that never connected QB are skipped, not queued.
//
// Jobs re-read the invoice when they run, so a retry always syncs the latest
// state. Doc ids are deterministic (one pending job per invoice/op) and creates
// carry an Intuit `requestid`, so retries never create duplicates in QB.

const { db } = require('../config/firebase');
const { FieldValue } = require('firebase-admin/firestore');
const {
  createQBInvoice, updateQBInvoice, voidQBInvoice, recordInvoicePayment,
  createQBCreditMemo, applyQBCreditMemo, createQBRefundReceipt,
} = require('./quickbooks');
const { allocateLines } = require('./adjustments');

const QUEUE       = 'qb_sync_queue';
const MAX_TRIES   = 10;
const BASE_DELAY  = 60_000;            // 1 min, doubling…
const MAX_DELAY   = 6 * 60 * 60_000;   // …capped at 6 h

function isNotConnected(err) {
  return /has not connected QuickBooks|No QB token|QB_CLIENT_ID/.test(err?.message || '');
}

function errText(err) {
  const fault = err?.response?.data?.Fault?.Error?.[0];
  return fault ? `${fault.Message}: ${fault.Detail}` : (err?.message || String(err));
}

async function loadInvoice(invoiceId) {
  const snap = await db.collection('invoices').doc(invoiceId).get();
  return snap.exists ? { id: snap.id, ...snap.data() } : null;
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
  await db.collection('invoices').doc(inv.id).update({ qbInvoiceId });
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
    const ref = db.collection('credit_notes').doc(creditNoteId);
    const cn  = (await ref.get()).data();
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
      await ref.update({ qbCreditMemoId: cn.qbCreditMemoId });
    }
    if (cn.applied > 0 && !cn.qbApplicationId) {
      cn.qbApplicationId = await applyQBCreditMemo({
        businessId: cn.businessId, qbInvoiceId, qbCreditMemoId: cn.qbCreditMemoId,
        amount: cn.applied, note, requestId: `cnapl_${creditNoteId}`,
      }) || 'auto';
      await ref.update({ qbApplicationId: cn.qbApplicationId });
    }
    if (refund > 0 && !cn.qbRefundReceiptId) {
      cn.qbRefundReceiptId = await createQBRefundReceipt({
        ...customer,
        lineItems: allocateLines(inv.lineItems, refund),
        docNumber: `${cn.creditNoteNumber}-R`, note: `Refund: ${note}`, requestId: `rf_${creditNoteId}`,
      });
      await ref.update({ qbRefundReceiptId: cn.qbRefundReceiptId });
    }
  },

  // args: { invoiceId } — applies the family credit used on this invoice to its
  // QB invoice (links the source credit memos). Waits for those memos to exist.
  async applyCredit({ invoiceId }) {
    const inv = await loadInvoice(invoiceId);
    if (!inv || !inv.parentEmail || !(inv.creditsApplied || []).length) return;
    const qbInvoiceId = await ensureQBInvoice(inv);
    const uses = [...inv.creditsApplied];
    for (const [i, use] of uses.entries()) {
      if (use.qbPaymentId) continue;
      const cn = (await db.collection('credit_notes').doc(use.creditNoteId).get()).data();
      if (!cn?.qbCreditMemoId) throw new Error(`Credit memo for ${use.creditNoteNumber} not in QuickBooks yet`);
      uses[i] = {
        ...use,
        qbPaymentId: await applyQBCreditMemo({
          businessId: inv.businessId, qbInvoiceId, qbCreditMemoId: cn.qbCreditMemoId, amount: use.amount,
          note: `Family credit ${use.creditNoteNumber} applied to ${inv.invoiceNumber}`,
          requestId: `crapl_${invoiceId}_${use.creditNoteId}`,
        }) || 'auto', // 'auto' = QB had already applied it
      };
      await db.collection('invoices').doc(invoiceId).update({ creditsApplied: uses });
    }
  },

  // args: { businessId, invoiceId?, email, name, amount, currency, receiptNumber,
  //         paymentMethod, lineItems?, markPath? }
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
    if (args.markPath) {
      try {
        await db.doc(args.markPath).update({ qbPaymentId: String(qbId ?? ''), qbSyncedAt: FieldValue.serverTimestamp() });
      } catch (e) {
        console.error(`[QBSync] Booked ${args.receiptNumber} (QB ${qbId}) but could not mark ${args.markPath}: ${e.message}`);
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
      await db.collection(QUEUE).doc(id).set({
        op, args,
        businessId:    args.businessId || null,
        status:        'pending',
        attempts:      1,
        lastError:     errText(err),
        nextAttemptAt: Date.now() + BASE_DELAY,
        createdAt:     FieldValue.serverTimestamp(),
        updatedAt:     FieldValue.serverTimestamp(),
      });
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
    // Small queue: filter due jobs in memory (avoids a composite index).
    const snap = await db.collection(QUEUE).where('status', '==', 'pending').limit(100).get();
    const due  = snap.docs.filter((d) => (d.data().nextAttemptAt || 0) <= Date.now());

    for (const doc of due) {
      const job = doc.data();
      try {
        await OPS[job.op](job.args);
        await doc.ref.update({ status: 'done', updatedAt: FieldValue.serverTimestamp() });
        console.log(`[QBSync] Retry succeeded: ${doc.id} (attempt ${job.attempts + 1})`);
      } catch (err) {
        const attempts = job.attempts + 1;
        const giveUp   = attempts >= MAX_TRIES || isNotConnected(err);
        await doc.ref.update({
          status:        giveUp ? 'failed' : 'pending',
          attempts,
          lastError:     errText(err),
          nextAttemptAt: Date.now() + Math.min(BASE_DELAY * 2 ** attempts, MAX_DELAY),
          updatedAt:     FieldValue.serverTimestamp(),
        });
        console.error(`[QBSync] Retry ${attempts} failed for ${doc.id}${giveUp ? ' — giving up' : ''}: ${errText(err)}`);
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
