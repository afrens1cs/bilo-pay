// Pure payment arithmetic — no I/O, so it can be unit-tested exhaustively.

// Round to cents to avoid floating-point drift (0.1 + 0.2 !== 0.3).
function round2(n) {
  return Math.round(Number(n) * 100) / 100;
}

// The invoice state after one payment of `amount` is applied.
function applyPayment(invoice, amount) {
  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt <= 0) {
    throw new Error(`Invalid payment amount: ${amount}`);
  }
  const amountPaid = round2(Number(invoice.amountPaid || 0) + amt);
  const amountDue  = round2(Number(invoice.amountDue || 0));
  const fullyPaid  = amountPaid >= amountDue;
  return {
    amountPaid,
    fullyPaid,
    status:  fullyPaid ? 'paid' : 'partial',
    balance: Math.max(0, round2(amountDue - amountPaid)),
  };
}

// What the payer may pay right now. Partial payments are allowed if the
// business turned them on (Settings → Payment) or the invoice itself allows
// them; either way a payment can never exceed the outstanding balance.
function paymentRules(invoice, biz) {
  const balance = Math.max(0, round2(Number(invoice.amountDue || 0) - Number(invoice.amountPaid || 0)));
  const partialAllowed = !!(biz?.allowPartialPayments || invoice.partialPaymentAllowed);
  const minimum = partialAllowed
    ? Math.min(balance, Number(invoice.minimumPayment || biz?.minimumPartialPayment || 1))
    : balance;
  const payable = balance > 0 && !['paid', 'cancelled'].includes(invoice.status);
  return { balance, partialAllowed, minimum, payable };
}

// Returns an error message if `amount` isn't an acceptable payment, else null.
function checkPaymentAmount(invoice, biz, amount) {
  const { balance, partialAllowed, minimum, payable } = paymentRules(invoice, biz);
  const fmt = (n) => `KES ${Number(n).toLocaleString('en-KE')}`;
  if (!payable) return invoice.status === 'cancelled' ? 'This invoice has been cancelled' : 'This invoice is already fully paid';
  if (amount > balance) return `Amount is more than the balance due (${fmt(balance)})`;
  if (!partialAllowed && amount !== balance) return `This invoice must be paid in full (${fmt(balance)})`;
  if (amount < minimum) return `Minimum payment is ${fmt(minimum)}`;
  return null;
}

// Firestore doc ids can't contain "/" and must be ≤1500 bytes; receipt numbers
// are used as ledger doc ids so the same receipt can only ever be recorded once.
function receiptDocId(receiptNumber) {
  const id = String(receiptNumber || '').trim().replace(/[\/\s]/g, '_').slice(0, 200);
  if (!id || id === '.' || id === '..' || /^__.*__$/.test(id)) {
    throw new Error(`Invalid receipt number: ${receiptNumber}`);
  }
  return id;
}

module.exports = { round2, applyPayment, paymentRules, checkPaymentAmount, receiptDocId };
