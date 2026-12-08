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
const db = require('../config/db');

const round2 = (n) => Math.round(Number(n) * 100) / 100;

function familyId(businessId, email) {
  const key = crypto.createHash('sha1').update(String(email).trim().toLowerCase()).digest('hex').slice(0, 24);
  return `${businessId}_${key}`;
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
  return db.tx(async (c) => {
    const inv = await c.one('select * from invoices where id = $1 for update', [invoiceId]);
    if (!inv) throw httpError(404, 'Invoice not found');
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

    const { n: seq } = await c.one("select next_counter($1, 'credit_note') as n", [inv.businessId]);
    const creditNoteNumber = `CN-${new Date().getFullYear()}-${String(seq).padStart(4, '0')}`;

    const newNet = round2(net - amount);
    const newDue = Math.max(0, round2(amountDue - amount));
    const status = statusFor({ net: newNet, amountDue: newDue, amountPaid });

    const creditNote = await c.insert('credit_notes', {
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
      lineItems:       db.json(allocateLines(inv.lineItems, amount, reason || `Credit on ${inv.invoiceNumber}`)),
      cancelsInvoice:  status === 'cancelled',
      createdBy,
    });

    const updated = await c.update('invoices', { id: invoiceId }, {
      amountDue:      newDue,
      creditedAmount: round2(Number(inv.creditedAmount || 0) + amount),
      ...(treatment === 'refund' ? { refundedAmount: round2(Number(inv.refundedAmount || 0) + excess) } : {}),
      ...(treatment === 'credit' ? { creditCarried:  round2(Number(inv.creditCarried || 0) + excess) } : {}),
      status,
      ...(status === 'cancelled' ? { cancelledAt: db.NOW, cancelReason: reason || null } : {}),
      ...(status === 'paid' && !inv.paidAt ? { paidAt: db.NOW } : {}),
    });

    if (treatment === 'credit' && inv.parentEmail) {
      const id = familyId(inv.businessId, inv.parentEmail);
      await c.query(
        `insert into family_credits (id, business_id, parent_email, parent_name, balance) values ($1, $2, $3, $4, $5)
         on conflict (id) do update set balance = family_credits.balance + excluded.balance,
           parent_name = coalesce(excluded.parent_name, family_credits.parent_name), updated_at = now()`,
        [id, inv.businessId, String(inv.parentEmail).trim().toLowerCase(), inv.parentName || null, excess]);
      await c.query(
        `insert into family_credit_entries (family_credit_id, credit_note_id, credit_note_number, amount, remaining, position)
         values ($1, $2, $3, $4, $4, (select coalesce(max(position) + 1, 0) from family_credit_entries where family_credit_id = $1))`,
        [id, creditNote.id, creditNoteNumber, excess]);
    }

    return { creditNote, invoice: updated };
  });
}

// ── Family credit ─────────────────────────────────────────────────────────────
// Uses the family's credit (oldest first) against an invoice's unpaid balance.
// Returns the amount applied (0 if none).
async function applyFamilyCredit(invoiceId) {
  return db.tx(async (c) => {
    const inv = await c.one('select * from invoices where id = $1 for update', [invoiceId]);
    if (!inv || !inv.parentEmail || inv.status === 'cancelled') return 0;

    const famId = familyId(inv.businessId, inv.parentEmail);
    const fam = await c.one('select * from family_credits where id = $1 for update', [famId]);
    if (!fam || !(fam.balance > 0)) return 0;

    const amountPaid = Number(inv.amountPaid || 0);
    let left = Math.min(fam.balance, Math.max(0, round2(inv.amountDue - amountPaid)));
    if (!(left > 0)) return 0;

    const entries = await c.query(
      'select * from family_credit_entries where family_credit_id = $1 and remaining > 0 order by position', [famId]);
    const uses = [];
    for (const e of entries) {
      if (left <= 0) break;
      const take = round2(Math.min(e.remaining, left));
      left = round2(left - take);
      uses.push({ creditNoteId: e.creditNoteId, creditNoteNumber: e.creditNoteNumber, amount: take });
      await c.query('update family_credit_entries set remaining = remaining - $3 where family_credit_id = $1 and credit_note_id = $2',
        [famId, e.creditNoteId, take]);
    }
    const used = round2(uses.reduce((sum, u) => sum + u.amount, 0));
    if (!(used > 0)) return 0;

    const newDue = round2(inv.amountDue - used);
    await c.update('family_credits', { id: famId }, { balance: round2(fam.balance - used) }, { returning: null });
    for (const u of uses) await c.insert('invoice_credit_applications', { invoiceId, ...u }, { returning: null });
    await c.update('invoices', { id: invoiceId }, {
      amountDue:     newDue,
      creditApplied: round2(Number(inv.creditApplied || 0) + used),
      ...(newDue <= amountPaid ? { status: 'paid', paidAt: db.NOW } : {}),
    }, { returning: null });
    console.log(`[Credit] Applied KES ${used} family credit to ${inv.invoiceNumber}`);
    return used;
  });
}

async function getFamilyCredit(businessId, email) {
  if (!email) return 0;
  const row = await db.one('select balance from family_credits where id = $1', [familyId(businessId, email)]);
  return row ? Number(row.balance || 0) : 0;
}

// The adjustment arrays the dashboard shows on an invoice (Firestore kept them
// on the invoice itself): creditNotes, debitNotes, creditsApplied.
async function loadAdjustments(invoices) {
  const list = [].concat(invoices).filter(Boolean);
  const ids = list.map((i) => i.id);
  if (!ids.length) return invoices;
  const [cns, dns, uses] = await Promise.all([
    db.query('select id, invoice_id, credit_note_number, amount from credit_notes where invoice_id = any($1) order by created_at', [ids]),
    db.query('select id, related_invoice_id, invoice_number, total_amount from invoices where related_invoice_id = any($1) order by created_at', [ids]),
    db.query('select invoice_id, credit_note_id, credit_note_number, amount, qb_payment_id from invoice_credit_applications where invoice_id = any($1) order by id', [ids]),
  ]);
  for (const inv of list) {
    inv.creditNotes = cns.filter((x) => x.invoiceId === inv.id).map((x) => ({ id: x.id, number: x.creditNoteNumber, amount: x.amount }));
    inv.debitNotes = dns.filter((x) => x.relatedInvoiceId === inv.id).map((x) => ({ id: x.id, number: x.invoiceNumber, amount: x.totalAmount }));
    inv.creditsApplied = uses.filter((x) => x.invoiceId === inv.id).map((x) => ({
      creditNoteId: x.creditNoteId, creditNoteNumber: x.creditNoteNumber, amount: x.amount, ...(x.qbPaymentId ? { qbPaymentId: x.qbPaymentId } : {}),
    }));
  }
  return invoices;
}

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

module.exports = { issueCreditNote, applyFamilyCredit, getFamilyCredit, loadAdjustments, allocateLines };
