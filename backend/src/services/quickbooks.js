const axios = require('axios');
const https = require('https');
const { db } = require('../config/firebase');
const { FieldValue } = require('firebase-admin/firestore');

// Force IPv4 — Node 18+ tries IPv6 first which times out on some networks
const ipv4Agent = new https.Agent({ family: 4 });

const QB_AUTH_URL  = 'https://appcenter.intuit.com/connect/oauth2';
const QB_TOKEN_URL = 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer';

function getEnv() {
  return process.env.QB_ENVIRONMENT === 'production' ? 'production' : 'sandbox';
}
function getBaseUrl() {
  return getEnv() === 'production'
    ? 'https://quickbooks.api.intuit.com'
    : 'https://sandbox-quickbooks.api.intuit.com';
}
function getClientCredentials() {
  const clientId     = process.env.QB_CLIENT_ID;
  const clientSecret = process.env.QB_CLIENT_SECRET;
  if (!clientId || !clientSecret) throw new Error('QB_CLIENT_ID and QB_CLIENT_SECRET must be set');
  return { clientId, clientSecret };
}
function qbHeaders(token) {
  return { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Content-Type': 'application/json' };
}
// `requestid` makes a create idempotent: if a retry reaches Intuit with the same
// id, QB returns the original result instead of creating a duplicate.
function qbParams(requestId) {
  return { minorversion: 65, ...(requestId ? { requestid: String(requestId).slice(0, 50) } : {}) };
}

// ── Auth / token management ───────────────────────────────────────────────────

function buildAuthUrl(redirectUri, state) {
  const { clientId } = getClientCredentials();
  const params = new URLSearchParams({
    client_id: clientId, scope: 'com.intuit.quickbooks.accounting',
    redirect_uri: redirectUri, response_type: 'code', state: state || 'bilohub',
  });
  return `${QB_AUTH_URL}?${params.toString()}`;
}

async function exchangeCodeForTokens(code, redirectUri) {
  const { clientId, clientSecret } = getClientCredentials();
  const res = await axios.post(QB_TOKEN_URL,
    `grant_type=authorization_code&code=${encodeURIComponent(code)}&redirect_uri=${encodeURIComponent(redirectUri)}`,
    { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, auth: { username: clientId, password: clientSecret }, httpsAgent: ipv4Agent, timeout: 15000 });
  return res.data;
}

async function refreshAccessToken(businessId) {
  const snap = await db.collection('quickbooks_tokens').doc(businessId).get();
  if (!snap.exists) throw new Error(`No QB token for businessId=${businessId}`);
  const { refreshToken, realmId } = snap.data();
  const { clientId, clientSecret } = getClientCredentials();
  const res = await axios.post(QB_TOKEN_URL,
    new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken }),
    { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, auth: { username: clientId, password: clientSecret }, httpsAgent: ipv4Agent, timeout: 15000 });
  await storeTokens(businessId, res.data, realmId);
  console.log(`[QB] Token refreshed for businessId=${businessId}`);
  return res.data.access_token;
}

async function storeTokens(businessId, tokens, realmId) {
  await db.collection('quickbooks_tokens').doc(businessId).set({
    businessId, realmId,
    accessToken: tokens.access_token, refreshToken: tokens.refresh_token,
    expiresAt: Date.now() + tokens.expires_in * 1000,
    environment: getEnv(), updatedAt: FieldValue.serverTimestamp(),
  });
}

async function getAccessToken(businessId) {
  const snap = await db.collection('quickbooks_tokens').doc(businessId).get();
  if (!snap.exists) throw new Error(`Business ${businessId} has not connected QuickBooks`);
  const data = snap.data();
  if (Date.now() > data.expiresAt - 60_000) return refreshAccessToken(businessId);
  return data.accessToken;
}

async function getRealmId(businessId) {
  const snap = await db.collection('quickbooks_tokens').doc(businessId).get();
  if (!snap.exists) throw new Error(`Business ${businessId} has not connected QuickBooks`);
  return snap.data().realmId;
}

// ── Line item → QB Product mapping ───────────────────────────────────────────
// Each rule maps a BiloPay line item description to the QB Product/Service name.
// The QB product determines the Income Account in QuickBooks automatically.
// Products must exist in the QB company's product/service list (DCK Product List).

// Canonical QB product/service names — the "DCK Product List". The dashboard
// invoice form offers these as a dropdown; when one is picked verbatim we map it
// exactly (see mapToQBItem) instead of relying on the regex rules below.
const QB_ITEMS = [
  'Dance Classes', 'RAD Fees', 'Dance Wear', 'Assessments and Evaluations',
  'Registration Fees', 'Workshop', 'Company Auditions', 'Performance Charges',
  'Ticket Sales', 'Discount', 'Penalty', 'Studio Utilization', 'Schools Program',
];

const QB_ITEM_RULES = [
  { pattern: /\brad\b|rad\s+exam|examination|exam\s+fee/i,             item: 'RAD Fees'                      },
  { pattern: /character\s*(shoes?|wear)?|dance\s*wear|dancewear|costume/i, item: 'Dance Wear'                },
  { pattern: /award|assessment|evaluation/i,                            item: 'Assessments and Evaluations'   },
  { pattern: /registration|reg\.?\s*fee/i,                              item: 'Registration Fees'             },
  { pattern: /workshop|training\s+camp|holiday\s+program|seminar/i,     item: 'Workshop'                      },
  { pattern: /audition/i,                                               item: 'Company Auditions'             },
  { pattern: /show\s+fee|performance\s+charge|recital|concert/i,        item: 'Performance Charges'           },
  { pattern: /ticket/i,                                                  item: 'Ticket Sales'                  },
  { pattern: /discount|sibling|bursary|reduction/i,                     item: 'Discount'                      },
  { pattern: /penalty|late\s+fee/i,                                     item: 'Penalty'                       },
  { pattern: /studio|rental|hire/i,                                     item: 'Studio Utilization'            },
  { pattern: /school\s+program|schools\s+term/i,                        item: 'Schools Program'               },
];

// Returns the QB Product name that should be used for a given line item description.
// Falls back to 'Dance Classes' (→ Term Fees income account) for all regular class fees.
function mapToQBItem(description) {
  const d = (description || '').trim();
  // Exact match to a known product (e.g. chosen from the dashboard dropdown) → use
  // as-is. Also covers products the regex rules would miss, e.g. "Schools Program".
  if (QB_ITEMS.includes(d)) return d;
  for (const rule of QB_ITEM_RULES) {
    if (rule.pattern.test(d)) return rule.item;
  }
  return 'Dance Classes';
}

// ── QB Item cache — fetches ALL items in one request, serves the rest from memory

const _itemCache    = {};   // `${realmId}:${itemName}` → id
const _cacheWarmed  = new Set(); // realmIds already bulk-fetched

async function warmItemCache(accessToken, realmId) {
  if (_cacheWarmed.has(realmId)) return;
  try {
    const res = await axios.get(`${getBaseUrl()}/v3/company/${realmId}/query`, {
      headers: qbHeaders(accessToken),
      params:  { query: 'SELECT * FROM Item MAXRESULTS 200', minorversion: 65 },
      httpsAgent: ipv4Agent,
      timeout:    10000,
    });
    const items = res.data?.QueryResponse?.Item || [];
    items.forEach(i => { _itemCache[`${realmId}:${i.Name}`] = i.Id; });
    _cacheWarmed.add(realmId);
    console.log(`[QB] Item cache warmed — ${items.length} items loaded`);
  } catch (e) {
    console.error(`[QB] Item cache warm failed: ${e.message}`);
  }
}

async function findQBItem(accessToken, realmId, itemName) {
  await warmItemCache(accessToken, realmId);   // no-op after first call
  return _itemCache[`${realmId}:${itemName}`] || null;
}

// ── Customer lookup / creation ────────────────────────────────────────────────

async function findOrCreateCustomer(accessToken, realmId, email, name) {
  const base = getBaseUrl();

  try {
    const query = `SELECT * FROM Customer WHERE PrimaryEmailAddr = '${email.replace(/'/g, "\\'")}'`;
    const res   = await axios.get(`${base}/v3/company/${realmId}/query`, {
      headers: qbHeaders(accessToken), params: { query, minorversion: 65 }, httpsAgent: ipv4Agent, timeout: 10000,
    });
    const list = res.data?.QueryResponse?.Customer || [];
    if (list.length > 0) {
      console.log(`[QB] Customer found: ${list[0].Id} (${list[0].DisplayName})`);
      return list[0].Id;
    }
  } catch (e) { console.error(`[QB] Customer search error: ${e.message}`); }

  // DisplayName must be unique in QB. If another customer (different email)
  // already has this name, keep the families separate as "Name (email)".
  const baseName = (name || email.split('@')[0]).slice(0, 100);
  for (const displayName of [baseName, `${baseName} (${email})`.slice(0, 100)]) {
    try {
      const res = await axios.post(`${base}/v3/company/${realmId}/customer`,
        { DisplayName: displayName, PrimaryEmailAddr: { Address: email } },
        { headers: qbHeaders(accessToken), params: { minorversion: 65 }, httpsAgent: ipv4Agent, timeout: 10000 });
      const id = res.data.Customer.Id;
      console.log(`[QB] Customer created: ${id} (${displayName})`);
      return id;
    } catch (e) {
      const code = e.response?.data?.Fault?.Error?.[0]?.code;
      if (code !== '6240') throw e; // 6240 = Duplicate Name Exists
      // "Name (email)" taken too → that customer is this family; reuse it.
      if (displayName !== baseName) {
        const q = `SELECT * FROM Customer WHERE DisplayName = '${displayName.replace(/'/g, "\\'")}'`;
        const r = await axios.get(`${base}/v3/company/${realmId}/query`, {
          headers: qbHeaders(accessToken), params: { query: q, minorversion: 65 }, httpsAgent: ipv4Agent, timeout: 10000,
        });
        const found = r.data?.QueryResponse?.Customer?.[0];
        if (found) return found.Id;
        throw e;
      }
      console.log(`[QB] Customer name "${baseName}" taken by another email — using "${baseName} (${email})"`);
    }
  }
}

// ── Sales Receipt ─────────────────────────────────────────────────────────────
// Creates a QB Sales Receipt = sale + immediate payment in one step.
// Each BiloPay line item is mapped to the correct QB Product via mapToQBItem(),
// so income flows to the right QB account (Term Fees, Examination Fees, etc.).

async function recordSalesReceipt({ businessId, email, name, lineItems, currency, receiptNumber, paymentMethod, invoiceNumber, requestId }) {
  const accessToken = await getAccessToken(businessId);
  const realmId     = await getRealmId(businessId);
  const base        = getBaseUrl();

  // Warm item cache once, then all lookups are instant from memory
  await warmItemCache(accessToken, realmId);
  const customerId = await findOrCreateCustomer(accessToken, realmId, email, name);

  const items   = (lineItems || []);
  const mapped  = items.map(item => ({ ...item, qbItemName: mapToQBItem(item.description || '') }));
  const itemIds = await Promise.all(mapped.map(i => findQBItem(accessToken, realmId, i.qbItemName)));

  const qbLines = mapped.map((item, idx) => {
    const qbItemId = itemIds[idx];
    console.log(`[QB] Line: "${item.description}" → ${item.qbItemName}${qbItemId ? '' : ' (not found)'}`);
    return {
      Amount:      Number(item.amount),
      DetailType:  'SalesItemLineDetail',
      Description: item.description,
      SalesItemLineDetail: {
        Qty: 1, UnitPrice: Number(item.amount),
        ...(qbItemId ? { ItemRef: { value: qbItemId, name: item.qbItemName } } : {}),
      },
    };
  });

  if (qbLines.length === 0) {
    const total    = lineItems?.reduce((s, i) => s + Number(i.amount), 0) || 0;
    const qbItemId = await findQBItem(accessToken, realmId, 'Dance Classes');
    qbLines.push({
      Amount: total, DetailType: 'SalesItemLineDetail',
      Description: invoiceNumber || 'Payment',
      SalesItemLineDetail: { Qty: 1, UnitPrice: total,
        ...(qbItemId ? { ItemRef: { value: qbItemId, name: 'Dance Classes' } } : {}) },
    });
  }

  const receipt = {
    CustomerRef: { value: customerId },
    CurrencyRef: { value: currency || 'KES' },
    Line:        qbLines,
    DocNumber:   receiptNumber,
    PrivateNote: [
      `BiloPay receipt: ${receiptNumber}`,
      paymentMethod ? `Method: ${paymentMethod}` : null,
      invoiceNumber ? `Invoice: ${invoiceNumber}` : null,
    ].filter(Boolean).join(' | '),
  };

  const res = await axios.post(`${base}/v3/company/${realmId}/salesreceipt`,
    receipt,
    { headers: qbHeaders(accessToken), params: qbParams(requestId), httpsAgent: ipv4Agent, timeout: 15000 });

  const id = res.data.SalesReceipt.Id;
  console.log(`[QB] Sales receipt ${id} created — ${receiptNumber} for ${email}`);
  return id;
}

// ── QB Invoice (outstanding — not yet paid) ───────────────────────────────────

// Maps BiloPay line items to QB invoice lines (item lookup via the DCK product list).
async function buildQBLines(accessToken, realmId, lineItems) {
  const mapped  = (lineItems || []).map(item => ({ ...item, qbItemName: mapToQBItem(item.description || '') }));
  const itemIds = await Promise.all(mapped.map(i => findQBItem(accessToken, realmId, i.qbItemName)));

  return mapped.map((item, idx) => {
    const qbItemId = itemIds[idx];
    console.log(`[QB] Invoice line: "${item.description}" → ${item.qbItemName}${qbItemId ? '' : ' (not found)'}`);
    return {
      Amount:      Number(item.amount),
      DetailType:  'SalesItemLineDetail',
      Description: item.description,
      SalesItemLineDetail: {
        Qty: 1, UnitPrice: Number(item.amount),
        ...(qbItemId ? { ItemRef: { value: qbItemId, name: item.qbItemName } } : {}),
      },
    };
  });
}

async function createQBInvoice({ businessId, email, name, lineItems, currency, invoiceNumber, dueDate, requestId }) {
  const accessToken = await getAccessToken(businessId);
  const realmId     = await getRealmId(businessId);
  const base        = getBaseUrl();

  await warmItemCache(accessToken, realmId);
  const customerId = await findOrCreateCustomer(accessToken, realmId, email, name);
  const qbLines    = await buildQBLines(accessToken, realmId, lineItems);

  const payload = {
    CustomerRef: { value: customerId },
    CurrencyRef: { value: currency || 'KES' },
    Line:        qbLines,
    DocNumber:   invoiceNumber,
    PrivateNote: `BiloPay invoice ${invoiceNumber}`,
    ...(dueDate ? { DueDate: new Date(dueDate).toISOString().split('T')[0] } : {}),
  };

  const res = await axios.post(`${base}/v3/company/${realmId}/invoice`,
    payload,
    { headers: qbHeaders(accessToken), params: qbParams(requestId), httpsAgent: ipv4Agent, timeout: 15000 });

  const id = res.data.Invoice.Id;
  console.log(`[QB] Invoice ${id} created for ${invoiceNumber} (${email})`);
  return id;
}

// Brings an existing QB invoice in line with the edited BiloPay invoice: lines,
// due date, and the customer (if the parent's email changed). Sparse update —
// QB needs the current SyncToken.
async function updateQBInvoice({ businessId, qbInvoiceId, lineItems, dueDate, email, name }) {
  const accessToken = await getAccessToken(businessId);
  const realmId     = await getRealmId(businessId);
  const base        = getBaseUrl();
  const opts        = { headers: qbHeaders(accessToken), params: { minorversion: 65 }, httpsAgent: ipv4Agent, timeout: 15000 };

  const current = (await axios.get(`${base}/v3/company/${realmId}/invoice/${qbInvoiceId}`, opts)).data.Invoice;
  await warmItemCache(accessToken, realmId);

  const customerId = email ? await findOrCreateCustomer(accessToken, realmId, email, name) : null;
  const moveCustomer = customerId && customerId !== current.CustomerRef?.value;

  const payload = {
    Id:        qbInvoiceId,
    SyncToken: current.SyncToken,
    sparse:    true,
    Line:      await buildQBLines(accessToken, realmId, lineItems),
    ...(moveCustomer ? { CustomerRef: { value: customerId } } : {}),
    ...(dueDate ? { DueDate: new Date(dueDate).toISOString().split('T')[0] } : {}),
  };

  await axios.post(`${base}/v3/company/${realmId}/invoice`, payload, opts);
  console.log(`[QB] Invoice ${qbInvoiceId} updated${moveCustomer ? ` (moved to customer ${customerId})` : ''}`);
}

// Voids a QB invoice: amounts go to zero but the record (and audit trail) stays.
// Already voided / deleted in QB counts as done.
async function voidQBInvoice({ businessId, qbInvoiceId }) {
  const accessToken = await getAccessToken(businessId);
  const realmId     = await getRealmId(businessId);
  const base        = getBaseUrl();
  const opts        = { headers: qbHeaders(accessToken), params: { minorversion: 65 }, httpsAgent: ipv4Agent, timeout: 15000 };

  let current;
  try {
    current = (await axios.get(`${base}/v3/company/${realmId}/invoice/${qbInvoiceId}`, opts)).data.Invoice;
  } catch (e) {
    if (e.response?.status === 400 || e.response?.status === 404) {
      console.log(`[QB] Invoice ${qbInvoiceId} not found — nothing to void`);
      return;
    }
    throw e;
  }
  if (/voided/i.test(current.PrivateNote || '') && Number(current.TotalAmt) === 0) return;

  await axios.post(`${base}/v3/company/${realmId}/invoice`,
    { Id: qbInvoiceId, SyncToken: current.SyncToken },
    { ...opts, params: { minorversion: 65, operation: 'void' } });
  console.log(`[QB] Invoice ${qbInvoiceId} voided`);
}

// ── Credit notes (QB Credit Memo / Refund Receipt) ────────────────────────────
// A credit note reverses income on the same products the invoice billed, so the
// right income accounts go down. What happens to the credit:
//   • applied to the invoice → linked with a zero-amount Payment (closes A/R)
//   • left unapplied        → sits on the customer as credit (deferral)
//   • refunded              → a Refund Receipt instead (income and cash both go down)

async function createQBCreditMemo({ businessId, email, name, lineItems, currency, docNumber, note, requestId }) {
  const accessToken = await getAccessToken(businessId);
  const realmId     = await getRealmId(businessId);

  await warmItemCache(accessToken, realmId);
  const customerId = await findOrCreateCustomer(accessToken, realmId, email, name);

  const res = await axios.post(`${getBaseUrl()}/v3/company/${realmId}/creditmemo`,
    {
      CustomerRef: { value: customerId },
      CurrencyRef: { value: currency || 'KES' },
      Line:        await buildQBLines(accessToken, realmId, lineItems),
      DocNumber:   docNumber,
      PrivateNote: note,
    },
    { headers: qbHeaders(accessToken), params: qbParams(requestId), httpsAgent: ipv4Agent, timeout: 15000 });

  const id = res.data.CreditMemo.Id;
  console.log(`[QB] Credit memo ${id} created — ${docNumber}`);
  return id;
}

// Applies `amount` of a credit memo to an invoice of the same customer: a
// Payment with TotalAmt 0 that links both (no money moves).
// Companies with "Automatically apply credits" on may already have applied the
// memo (QB does it when the next invoice is created), so only what's still
// unapplied on both sides is linked. Returns null when nothing was left to link.
async function applyQBCreditMemo({ businessId, qbInvoiceId, qbCreditMemoId, amount, note, requestId }) {
  const accessToken = await getAccessToken(businessId);
  const realmId     = await getRealmId(businessId);
  const base        = getBaseUrl();
  const opts        = { headers: qbHeaders(accessToken), params: { minorversion: 65 }, httpsAgent: ipv4Agent, timeout: 15000 };

  const inv  = (await axios.get(`${base}/v3/company/${realmId}/invoice/${qbInvoiceId}`, opts)).data.Invoice;
  const memo = (await axios.get(`${base}/v3/company/${realmId}/creditmemo/${qbCreditMemoId}`, opts)).data.CreditMemo;
  amount = Math.min(Number(amount), Number(inv.Balance), Number(memo.RemainingCredit));
  if (!(amount > 0)) {
    console.log(`[QB] Credit memo ${qbCreditMemoId} → invoice ${qbInvoiceId}: nothing left to link (already applied by QB)`);
    return null;
  }

  const res = await axios.post(`${base}/v3/company/${realmId}/payment`,
    {
      TotalAmt:    0,
      CustomerRef: inv.CustomerRef,
      PrivateNote: note,
      Line: [
        { Amount: Number(amount), LinkedTxn: [{ TxnId: qbInvoiceId,    TxnType: 'Invoice'    }] },
        { Amount: Number(amount), LinkedTxn: [{ TxnId: qbCreditMemoId, TxnType: 'CreditMemo' }] },
      ],
    },
    { ...opts, params: qbParams(requestId) });

  const id = res.data.Payment.Id;
  console.log(`[QB] Credit memo ${qbCreditMemoId} applied to invoice ${qbInvoiceId} (${amount}) — payment ${id}`);
  return id;
}

// The account a refund is paid out of: QB_REFUND_ACCOUNT_ID if set, else the
// company's first bank account, else Undeposited Funds (where BiloPay's M-Pesa
// payments land until they're deposited).
async function refundAccountRef(accessToken, realmId) {
  if (process.env.QB_REFUND_ACCOUNT_ID) return { value: process.env.QB_REFUND_ACCOUNT_ID };
  for (const where of ["AccountType = 'Bank'", "AccountSubType = 'UndepositedFunds'"]) {
    const res = await axios.get(`${getBaseUrl()}/v3/company/${realmId}/query`, {
      headers: qbHeaders(accessToken),
      params:  { query: `SELECT * FROM Account WHERE ${where} MAXRESULTS 1`, minorversion: 65 },
      httpsAgent: ipv4Agent, timeout: 10000,
    });
    const acct = res.data?.QueryResponse?.Account?.[0];
    if (acct) return { value: acct.Id, name: acct.Name };
  }
  throw new Error('No account in QuickBooks to refund from (set QB_REFUND_ACCOUNT_ID)');
}

async function createQBRefundReceipt({ businessId, email, name, lineItems, currency, docNumber, note, requestId }) {
  const accessToken = await getAccessToken(businessId);
  const realmId     = await getRealmId(businessId);

  await warmItemCache(accessToken, realmId);
  const customerId = await findOrCreateCustomer(accessToken, realmId, email, name);

  const res = await axios.post(`${getBaseUrl()}/v3/company/${realmId}/refundreceipt`,
    {
      CustomerRef:         { value: customerId },
      CurrencyRef:         { value: currency || 'KES' },
      DepositToAccountRef: await refundAccountRef(accessToken, realmId),
      Line:                await buildQBLines(accessToken, realmId, lineItems),
      DocNumber:           docNumber,
      PrivateNote:         note,
    },
    { headers: qbHeaders(accessToken), params: qbParams(requestId), httpsAgent: ipv4Agent, timeout: 15000 });

  const id = res.data.RefundReceipt.Id;
  console.log(`[QB] Refund receipt ${id} created — ${docNumber}`);
  return id;
}

// ── QB Payment (links to an existing QB Invoice) ──────────────────────────────
// Call this when a BiloPay invoice is paid. Links the payment to the QB Invoice
// so it clears off accounts receivable automatically.
// Falls back to Sales Receipt if no QB Invoice ID is available.

async function recordInvoicePayment({ businessId, email, name, amount, currency, receiptNumber, qbInvoiceId, paymentMethod, lineItems, invoiceNumber, requestId }) {
  // If we have a QB Invoice to link against, use QB Payment
  if (qbInvoiceId) {
    const accessToken = await getAccessToken(businessId);
    const realmId     = await getRealmId(businessId);
    const base        = getBaseUrl();

    const customerId = await findOrCreateCustomer(accessToken, realmId, email, name);

    const payment = {
      TotalAmt:    Number(amount),
      CustomerRef: { value: customerId },
      CurrencyRef: { value: currency || 'KES' },
      PrivateNote: `Receipt: ${receiptNumber}. Method: ${paymentMethod || 'M-Pesa'}.`,
      Line: [{
        Amount:    Number(amount),
        LinkedTxn: [{ TxnId: qbInvoiceId, TxnType: 'Invoice' }],
      }],
    };

    const res = await axios.post(`${base}/v3/company/${realmId}/payment`,
      payment,
      { headers: qbHeaders(accessToken), params: qbParams(requestId), httpsAgent: ipv4Agent, timeout: 15000 });

    const id = res.data.Payment.Id;
    console.log(`[QB] Payment ${id} applied to invoice ${qbInvoiceId} — ${receiptNumber}`);
    return id;
  }

  // No QB Invoice linked — fall back to Sales Receipt
  console.log(`[QB] No qbInvoiceId for receipt ${receiptNumber} — using Sales Receipt fallback`);
  return recordSalesReceipt({ businessId, email, name, lineItems, currency, receiptNumber, paymentMethod, invoiceNumber, requestId });
}

// ── Legacy wrapper (keeps existing callers working) ───────────────────────────

async function recordPayment({ businessId, email, name, amount, currency, receiptNumber, description }) {
  return recordSalesReceipt({
    businessId, email, name, currency, receiptNumber,
    lineItems:     [{ description: description || 'Payment', amount }],
    paymentMethod: 'M-Pesa',
  });
}

module.exports = {
  buildAuthUrl, exchangeCodeForTokens, storeTokens,
  getAccessToken, getRealmId,
  mapToQBItem,
  createQBInvoice,
  updateQBInvoice,
  voidQBInvoice,
  createQBCreditMemo,
  applyQBCreditMemo,
  createQBRefundReceipt,
  recordInvoicePayment,
  recordSalesReceipt,
  recordPayment,
};
