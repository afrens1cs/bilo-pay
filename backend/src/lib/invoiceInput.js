// Validates an invoice draft from the dashboard, a CSV row or a recurring
// schedule, and computes its totals ON THE SERVER. Amounts are whole KES
// (integers). Pure, so it is unit-tested exhaustively.

const { normalizeKePhone } = require('./phone');
const { isYmd, nairobiYmd } = require('./dates');

const MAX_AMOUNT = 10_000_000;   // KES, per line and per invoice
const MAX_ITEMS = 50;
const EMAIL = /^[^\s@<>"]{1,64}@[^\s@<>"]{1,190}\.[a-z]{2,24}$/i;

// Trim and strip control characters.
const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

// '5,000' / ' 5000 ' / 5000 -> 5000. Anything that isn't a whole number -> NaN.
function toWholeKes(v) {
  if (typeof v === 'number') return Number.isInteger(v) ? v : NaN;
  const s = String(v ?? '').trim().replace(/,/g, '').replace(/^KES\s*/i, '');
  return /^-?\d+$/.test(s) ? Number(s) : NaN;
}

// `d` may use either the customer* or the stored parent* field names.
// Returns { value, errors } — errors is { field: message }; value is null if any.
function validateInvoiceDraft(d = {}, { today = nairobiYmd() } = {}) {
  const errors = {};
  const name  = clean(d.customerName ?? d.parentName, 120);
  const emailRaw = clean(d.customerEmail ?? d.parentEmail, 254).toLowerCase();
  const phoneRaw = clean(d.customerPhone ?? d.parentPhone, 30);
  const reference = clean(d.reference, 80);

  if (!name) errors.customerName = 'Enter the customer’s name';
  if (emailRaw && !EMAIL.test(emailRaw)) errors.customerEmail = 'Enter a valid email address';
  const phone = phoneRaw ? normalizeKePhone(phoneRaw) : null;
  if (phoneRaw && !phone) errors.customerPhone = 'Enter a Kenyan mobile number, like 0712 345 678';
  if (!emailRaw && !phoneRaw) errors.customerEmail = 'Add an email or a phone number so the customer gets the invoice';

  const items = Array.isArray(d.lineItems) ? d.lineItems : [];
  const lineItems = [];
  if (items.length === 0) errors.lineItems = 'Add at least one line item';
  if (items.length > MAX_ITEMS) errors.lineItems = `No more than ${MAX_ITEMS} line items`;
  items.slice(0, MAX_ITEMS).forEach((it, i) => {
    const description = clean(it?.description, 200);
    const amount = toWholeKes(it?.amount);
    if (!description) errors[`lineItems.${i}.description`] = 'Describe this item';
    if (!Number.isInteger(amount) || amount === 0) errors[`lineItems.${i}.amount`] = 'Enter a whole amount in KES, like 5000';
    else if (Math.abs(amount) > MAX_AMOUNT) errors[`lineItems.${i}.amount`] = 'That amount is too large';
    lineItems.push({ description, amount });
  });
  const total = lineItems.reduce((s, i) => s + (Number.isInteger(i.amount) ? i.amount : 0), 0);
  if (lineItems.length && !Object.keys(errors).some((k) => k.startsWith('lineItems'))) {
    if (total < 1) errors.lineItems = 'The total must be at least KES 1';
    else if (total > MAX_AMOUNT) errors.lineItems = 'The total is too large';
  }

  const issueDate = d.issueDate ? clean(d.issueDate, 10) : today;
  if (!isYmd(issueDate)) errors.issueDate = 'Pick a valid issue date';
  const dueDate = d.dueDate ? clean(d.dueDate, 10) : null;
  if (dueDate && !isYmd(dueDate)) errors.dueDate = 'Pick a valid due date';
  else if (dueDate && isYmd(issueDate) && dueDate < issueDate) errors.dueDate = 'The due date can’t be before the issue date';

  const partialPaymentAllowed = d.partialPaymentAllowed === true || d.partialPaymentAllowed === 'true';
  let minimumPayment = null;
  if (partialPaymentAllowed && d.minimumPayment != null && d.minimumPayment !== '') {
    minimumPayment = toWholeKes(d.minimumPayment);
    if (!Number.isInteger(minimumPayment) || minimumPayment < 1) errors.minimumPayment = 'Enter a whole amount in KES';
    else if (minimumPayment > total) errors.minimumPayment = 'The minimum can’t be more than the total';
  }

  const students = (Array.isArray(d.students) ? d.students : [])
    .map((s) => ({ studentName: clean(s?.studentName, 120) })).filter((s) => s.studentName).slice(0, 20);

  if (Object.keys(errors).length) return { value: null, errors };
  return {
    errors: null,
    value: {
      parentName: name,
      parentEmail: emailRaw || null,
      parentPhone: phone,
      reference: reference || null,
      students,
      lineItems,
      totalAmount: total,
      amountDue: total,
      currency: 'KES',
      issueDate,
      dueDate,
      partialPaymentAllowed,
      minimumPayment,
    },
  };
}

// Which channels a "Send now" request may use for this invoice.
function sendChannels(send, invoice) {
  const s = send || {};
  return {
    email: s.email !== false && !!invoice.parentEmail,   // email stays the default
    sms: s.sms === true && !!invoice.parentPhone,
  };
}

module.exports = { validateInvoiceDraft, sendChannels, toWholeKes, MAX_AMOUNT, MAX_ITEMS };
