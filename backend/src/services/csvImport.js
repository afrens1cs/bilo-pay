// Bulk invoices from a CSV file. One row is one invoice, unless rows share an
// `invoice` value, in which case they become line items of one invoice.
//
// Columns (header row required, any order, case-insensitive):
//   name*, email, phone, for, description*, amount*, due_date, issue_date, invoice
// (* required; each invoice needs an email or a phone.)

const crypto = require('crypto');
const { FieldValue } = require('firebase-admin/firestore');
const { db } = require('../config/firebase');
const { parseCsv } = require('../lib/csv');
const { validateInvoiceDraft, sendChannels } = require('../lib/invoiceInput');
const { maskPhone } = require('../lib/phone');
const { createInvoice } = require('./invoices');
const { deliverInvoice } = require('./invoiceDelivery');
const { audit } = require('./audit');

const MAX_BYTES = 250 * 1024;
const MAX_ROWS = 500;
const CONCURRENCY = 5;

class ImportError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const ALIASES = {
  name: ['name', 'customer', 'customer_name', 'customer name', 'parent', 'parent_name', 'parent name'],
  email: ['email', 'e-mail', 'email address'],
  phone: ['phone', 'mobile', 'phone number', 'phone_number', 'msisdn'],
  reference: ['for', 'reference', 'ref'],
  description: ['description', 'item', 'line item', 'details'],
  amount: ['amount', 'amount (kes)', 'kes', 'price'],
  dueDate: ['due_date', 'due date', 'due'],
  issueDate: ['issue_date', 'issue date', 'date'],
  group: ['invoice', 'invoice_id', 'group'],
};

function mapHeader(header) {
  const idx = {};
  header.forEach((h, i) => {
    const key = String(h).trim().toLowerCase();
    for (const [field, names] of Object.entries(ALIASES)) {
      if (names.includes(key) && idx[field] === undefined) idx[field] = i;
    }
  });
  return idx;
}

// Accepts YYYY-MM-DD or DD/MM/YYYY (Kenyan order).
function normDate(v) {
  const s = String(v || '').trim();
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return s;
}

// Pure: parse + validate. Returns { columns, invoices, valid, invalid, totalAmount, fingerprint }.
function previewImport(csv, { today } = {}) {
  if (typeof csv !== 'string' || !csv.trim()) throw new ImportError('The file is empty');
  if (Buffer.byteLength(csv) > MAX_BYTES) throw new ImportError(`The file is too large. The limit is ${MAX_BYTES / 1024} KB`);
  const rows = parseCsv(csv);
  if (rows.length < 2) throw new ImportError('Add a header row and at least one invoice row');
  if (rows.length - 1 > MAX_ROWS) throw new ImportError(`Too many rows (${rows.length - 1}). The limit is ${MAX_ROWS} per file`);

  const idx = mapHeader(rows[0]);
  const missing = ['name', 'description', 'amount'].filter((f) => idx[f] === undefined);
  if (missing.length) throw new ImportError(`Missing column${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}`);
  if (idx.email === undefined && idx.phone === undefined) throw new ImportError('Add an email or a phone column');

  const cell = (r, f) => (idx[f] === undefined ? '' : String(r[idx[f]] ?? '').trim());

  // Group rows into invoices (rows without an `invoice` value stand alone).
  const groups = new Map();
  rows.slice(1).forEach((r, i) => {
    const line = i + 2; // spreadsheet line number (header is 1)
    const key = cell(r, 'group') ? `g:${cell(r, 'group').toLowerCase()}` : `l:${line}`;
    if (!groups.has(key)) groups.set(key, { key, lines: [], first: r });
    groups.get(key).lines.push({ line, r });
  });

  const invoices = [];
  for (const g of groups.values()) {
    const r = g.first;
    const draft = {
      customerName: cell(r, 'name'), customerEmail: cell(r, 'email'), customerPhone: cell(r, 'phone'),
      reference: cell(r, 'reference'), dueDate: normDate(cell(r, 'dueDate')) || null, issueDate: normDate(cell(r, 'issueDate')) || null,
      lineItems: g.lines.map(({ r: x }) => ({ description: cell(x, 'description'), amount: cell(x, 'amount') })),
    };
    const { value, errors } = validateInvoiceDraft(draft, today ? { today } : undefined);
    invoices.push({
      key: g.key,
      lines: g.lines.map((l) => l.line),
      name: draft.customerName,
      email: value?.parentEmail ?? (draft.customerEmail || null),
      phone: maskPhone(value?.parentPhone || draft.customerPhone || null),
      reference: draft.reference || null,
      dueDate: value?.dueDate ?? draft.dueDate,
      items: value?.lineItems.length ?? draft.lineItems.length,
      total: value?.amountDue ?? null,
      errors: errors ? Object.values(errors) : [],
      _value: value,
    });
  }
  const valid = invoices.filter((i) => !i.errors.length);
  return {
    fingerprint: crypto.createHash('sha256').update(csv).digest('hex'),
    invoices: invoices.map(({ _value, ...rest }) => rest),
    valid: valid.length,
    invalid: invoices.length - valid.length,
    totalAmount: valid.reduce((s, i) => s + i.total, 0),
    _drafts: valid,
  };
}

async function pool(items, n, fn) {
  const out = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }));
  return out;
}

// Creates the valid rows. Safe to call again with the same importId and file.
async function commitImport({ biz, businessId, importId, csv, send, actor, req }) {
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(String(importId || ''))) throw new ImportError('Missing import id');
  const preview = previewImport(csv);
  if (!preview.valid) throw new ImportError('No valid rows to import. Fix the errors and upload again');

  const importRef = db.collection('users').doc(businessId).collection('imports').doc(importId);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(importRef);
    if (snap.exists && snap.data().fingerprint !== preview.fingerprint) {
      throw new ImportError('This import was already used for a different file. Upload the file again', 409);
    }
    if (!snap.exists) {
      tx.create(importRef, {
        fingerprint: preview.fingerprint, status: 'running', rows: preview.invoices.length,
        valid: preview.valid, invalid: preview.invalid, createdAt: FieldValue.serverTimestamp(),
        createdBy: actor?.uid || null,
      });
    }
  });

  const docIdFor = (key) => `imp_${crypto.createHash('sha256').update(`${businessId}|${importId}|${key}`).digest('hex').slice(0, 24)}`;
  let created = 0, skipped = 0;
  const fresh = [];
  await pool(preview._drafts, CONCURRENCY, async (d) => {
    const docId = docIdFor(d.key);
    if ((await db.collection('invoices').doc(docId).get()).exists) { skipped++; return; }
    try {
      const inv = await createInvoice({ businessId, payload: { ...d._value, source: 'csv', importId, docId } });
      created++;
      fresh.push(inv);
    } catch (e) {
      if (e.code === 6 || /ALREADY_EXISTS/.test(e.message)) { skipped++; return; } // a parallel commit made it
      throw e;
    }
  });

  await importRef.update({ status: 'done', created: FieldValue.increment(created), finishedAt: FieldValue.serverTimestamp() });
  await audit(businessId, 'invoice.imported', { actor, req, target: { importId }, meta: { created, skipped, invalid: preview.invalid } });

  // Send in the background, one at a time (gentle on the email/SMS providers).
  (async () => {
    for (const inv of fresh) {
      await deliverInvoice(biz, inv, sendChannels(send, inv)).catch((e) => console.error(`[Import] Delivery failed for ${inv.invoiceNumber}: ${e.message}`));
    }
  })();

  return { created, skipped, invalid: preview.invalid, totalAmount: preview.totalAmount };
}

module.exports = { previewImport: (csv, o) => { const { _drafts, ...p } = previewImport(csv, o); return p; }, commitImport, ImportError, MAX_ROWS, MAX_BYTES, _previewImport: previewImport };
