// Invoice adjustments, done the accounting way: a sent invoice is never quietly
// rewritten once money has moved against it.
//
//   • Credit note — reduces an invoice (class dropped, discount granted late,
//     student deferred or withdrew). Covers the unpaid balance first; anything
//     beyond that comes out of money already paid, and is either kept as family
//     credit (applied to the family's next invoice) or refunded.
//   • Debit note  — extra charges on an invoice → a new linked invoice.
//   • Family credit — per business + parent email; applied automatically to the
//     family's next invoice.
//
// Amounts live on the invoice like this:
//   amountDue = lines − discount − creditedAmount − creditApplied
//   balance   = amountDue − amountPaid   (amountPaid is cash only)

const crypto = require('crypto');
const { db } = require('../config/firebase');
const { FieldValue } = require('firebase-admin/firestore');

const round2 = (n) => Math.round(Number(n) * 100) / 100;

function familyRef(businessId, email) {
  const key = crypto.createHash('sha1').update(String(email).trim().toLowerCase()).digest('hex').slice(0, 24);
  return db.collection('family_credits').doc(`${businessId}_${key}`);
}

// Splits `amount` across the invoice's lines in proportion to their amounts, so
// a credit reverses income on the same products (and income accounts) the
// invoice billed. Rounding residue goes on the largest line.
function allocateLines(lineItems, amount, fallback = 'Credit') {
  const lines = (lineItems || []).filter((l) => Number(l.amount) !== 0);
  const total = lines.reduce((s, l) => s + Number(l.amount), 0);
  if (!lines.length || total <= 0) return [{ description: fallback, amount: round2(amount) }];

  const out = lines.map((l) => ({ description: l.description, amount: round2(Number(l.amount) * amount / total) }));
  const residue = round2(amount - out.reduce((s, l) => s + l.amount, 0));
  const big = out.reduce((bi, l, i) => (l.amount > out[bi].amount ? i : bi), 0);
  out[big].amount = round2(out[big].amount + residue);
  return out.filter((l) => l.amount !== 0);
}

function statusFor({ net, amountDue, amountPaid }) {
  if (net <= 0) return 'cancelled';
  if (amountDue <= amountPaid) return 'paid';
  return amountPaid > 0 ? 'partial' : 'sent';
}

// ── Credit note ───────────────────────────────────────────────────────────────
// amount: up to the invoice's net value (amountDue + creditApplied).
// excessTreatment: what happens to money already paid that the credit releases —
//   'credit' (family credit, the default) or 'refund' (paid back to the parent).
async function issueCreditNote({ invoiceId, amount, reason, excessTreatment = 'credit', createdBy = null }) {
  const invRef     = db.collection('invoices').doc(invoiceId);
  const counterRef = db.collection('invoice_counters');
  const cnRef      = db.collection('credit_notes').doc();

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(invRef);
    if (!snap.exists) throw httpError(404, 'Invoice not found');
    const inv = snap.data();
    if (inv.status === 'cancelled') throw httpError(409, 'Invoice is already cancelled');

    const amountDue     = Number(inv.amountDue || 0);
    const amountPaid    = Number(inv.amountPaid || 0);
    const creditApplied = Number(inv.creditApplied || 0);
    const net           = round2(amountDue + creditApplied);

    amount = round2(amount);
    if (!(amount > 0)) throw httpError(400, 'Credit amount must be greater than zero');
    if (amount > net) throw httpError(400, `Credit amount exceeds the invoice value (KES ${net.toLocaleString('en-KE')})`);

    const balance = Math.max(0, round2(amountDue - amountPaid));
    const applied = Math.min(amount, balance);          // clears what's still owed
    const excess  = round2(amount - applied);           // comes out of what was already settled
    const treatment = excess > 0 ? (excessTreatment === 'refund' ? 'refund' : 'credit') : null;

    const counterDoc = counterRef.doc(inv.businessId);
    const counter    = await tx.get(counterDoc);
    const famRef     = treatment === 'credit' && inv.parentEmail ? familyRef(inv.businessId, inv.parentEmail) : null;
    const fam        = famRef ? await tx.get(famRef) : null;

    const seq = (counter.exists ? counter.data().creditNoteCount || 0 : 0) + 1;
    const creditNoteNumber = `CN-${new Date().getFullYear()}-${String(seq).padStart(4, '0')}`;

    const newNet = round2(net - amount);
    const newDue = Math.max(0, round2(amountDue - amount));
    const status = statusFor({ net: newNet, amountDue: newDue, amountPaid });

    const creditNote = {
      businessId:      inv.businessId,
      invoiceId,
      invoiceNumber:   inv.invoiceNumber,
      creditNoteNumber,
      amount,
      applied,
      excess,
      excessTreatment: treatment,
      reason:          reason || null,
      parentName:      inv.parentName || null,
      parentEmail:     inv.parentEmail || null,
      currency:        inv.currency || 'KES',
      lineItems:       allocateLines(inv.lineItems, amount, reason || `Credit on ${inv.invoiceNumber}`),
      cancelsInvoice:  status === 'cancelled',
      createdBy,
      createdAt:       FieldValue.serverTimestamp(),
    };

    tx.set(counterDoc, { creditNoteCount: seq }, { merge: true });
    tx.set(cnRef, creditNote);
    tx.update(invRef, {
      amountDue:      newDue,
      creditedAmount: round2(Number(inv.creditedAmount || 0) + amount),
      ...(treatment === 'refund' ? { refundedAmount: round2(Number(inv.refundedAmount || 0) + excess) } : {}),
      ...(treatment === 'credit' ? { creditCarried:  round2(Number(inv.creditCarried || 0) + excess) } : {}),
      creditNotes:    FieldValue.arrayUnion({ id: cnRef.id, number: creditNoteNumber, amount }),
      status,
      ...(status === 'cancelled' ? { cancelledAt: FieldValue.serverTimestamp(), cancelReason: reason || null } : {}),
      ...(status === 'paid' && !inv.paidAt ? { paidAt: FieldValue.serverTimestamp() } : {}),
      updatedAt:      FieldValue.serverTimestamp(),
    });

    if (famRef) {
      const prev = fam.exists ? fam.data() : { entries: [], balance: 0 };
      tx.set(famRef, {
        businessId:  inv.businessId,
        parentEmail: String(inv.parentEmail).trim().toLowerCase(),
        parentName:  inv.parentName || null,
        balance:     round2(Number(prev.balance || 0) + excess),
        entries:     [...(prev.entries || []), { creditNoteId: cnRef.id, creditNoteNumber, amount: excess, remaining: excess }],
        updatedAt:   FieldValue.serverTimestamp(),
      });
    }

    return {
      creditNote: { id: cnRef.id, ...creditNote },
      invoice:    { id: invoiceId, ...inv, amountDue: newDue, status },
    };
  });
}

// ── Family credit ─────────────────────────────────────────────────────────────
// Uses the family's credit (oldest first) against an invoice's unpaid balance.
// Returns the amount applied (0 if none).
async function applyFamilyCredit(invoiceId) {
  const invRef = db.collection('invoices').doc(invoiceId);

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(invRef);
    if (!snap.exists) return 0;
    const inv = snap.data();
    if (!inv.parentEmail || inv.status === 'cancelled') return 0;

    const famRef = familyRef(inv.businessId, inv.parentEmail);
    const fam    = await tx.get(famRef);
    if (!fam.exists || !(fam.data().balance > 0)) return 0;

    const amountPaid = Number(inv.amountPaid || 0);
    let   left       = Math.min(fam.data().balance, Math.max(0, round2(inv.amountDue - amountPaid)));
    if (!(left > 0)) return 0;

    const uses    = [];
    const entries = (fam.data().entries || []).map((e) => {
      if (left <= 0 || !(e.remaining > 0)) return e;
      const take = Math.min(e.remaining, left);
      left = round2(left - take);
      uses.push({ creditNoteId: e.creditNoteId, creditNoteNumber: e.creditNoteNumber, amount: round2(take) });
      return { ...e, remaining: round2(e.remaining - take) };
    });
    const used = round2(uses.reduce((s, u) => s + u.amount, 0));
    if (!(used > 0)) return 0;

    const newDue = round2(inv.amountDue - used);
    tx.update(famRef, { entries, balance: round2(fam.data().balance - used), updatedAt: FieldValue.serverTimestamp() });
    tx.update(invRef, {
      amountDue:      newDue,
      creditApplied:  round2(Number(inv.creditApplied || 0) + used),
      creditsApplied: [...(inv.creditsApplied || []), ...uses],
      ...(newDue <= amountPaid ? { status: 'paid', paidAt: FieldValue.serverTimestamp() } : {}),
      updatedAt:      FieldValue.serverTimestamp(),
    });
    console.log(`[Credit] Applied KES ${used} family credit to ${inv.invoiceNumber}`);
    return used;
  });
}

async function getFamilyCredit(businessId, email) {
  if (!email) return 0;
  const snap = await familyRef(businessId, email).get();
  return snap.exists ? Number(snap.data().balance || 0) : 0;
}

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

module.exports = { issueCreditNote, applyFamilyCredit, getFamilyCredit, allocateLines };
