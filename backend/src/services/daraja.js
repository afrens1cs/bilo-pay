const axios = require('axios');
const { stkParties, studentReference } = require('../lib/mpesaParties');
const { cleanStudentName, invoiceStudents, insertTransaction } = require('../lib/studentName');
const NodeCache = require('node-cache');
const { config } = require('../config/daraja');
const db = require('../config/db');
const { sanitizePhone, withCallbackToken } = require('../middleware/mpesaSecurity');
const { loadPasskey } = require('./businessCredentials');
const { auditEvent } = require('./audit');
const { encrypt } = require('../lib/secretBox');

const tokenCache = new NodeCache({ stdTTL: 3500, checkperiod: 60 });
const TOKEN_CACHE_KEY = 'daraja_access_token';

async function getAccessToken() {
  const cached = tokenCache.get(TOKEN_CACHE_KEY);
  if (cached) return cached;

  const credentials = Buffer.from(
    `${config.consumerKey}:${config.consumerSecret}`
  ).toString('base64');

  try {
    const response = await axios.get(
      `${config.baseUrl}/oauth/v1/generate?grant_type=client_credentials`,
      { headers: { Authorization: `Basic ${credentials}` } }
    );
    const token = response.data.access_token;
    tokenCache.set(TOKEN_CACHE_KEY, token);
    console.log('[Daraja] Access token obtained successfully');
    return token;
  } catch (err) {
    const status = err.response?.status;
    const code = err.response?.data?.errorCode;
    console.error(`[Daraja] Failed to get access token: HTTP ${status} code ${code}`);
    throw new Error('Failed to get Daraja access token');
  }
}

function generateTimestamp() {
  const now = new Date();
  const f = new Intl.DateTimeFormat('en-KE', {
    timeZone: 'Africa/Nairobi',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = Object.fromEntries(f.formatToParts(now).map(({ type, value }) => [type, value]));
  return `${parts.year}${parts.month}${parts.day}${parts.hour}${parts.minute}${parts.second}`;
}

function generatePassword(shortcode, passkey, timestamp) {
  return Buffer.from(`${shortcode}${passkey}${timestamp}`).toString('base64');
}

// The business profile plus its decrypted Daraja passkey (backend use only:
// never send the result to a client as-is).
async function getBusinessCredentials(businessId) {
  if (!businessId) return null;
  try {
    const biz = await db.one('select * from businesses where id = $1', [businessId]);
    if (!biz) return null;
    return { ...biz, businessId: biz.id, passkey: await loadPasskey(businessId) };
  } catch (err) {
    console.error(`[Daraja] Failed to fetch credentials for business ${businessId}: ${err.message}`);
    // A database outage is not "no such business": let the caller answer
    // with a retryable error instead of telling the customer the link is wrong.
    if (db.isConnError(err)) throw err;
    return null;
  }
}

// A business's payment row by id (CheckoutRequestID / C2B TransID), or null.
async function getTransaction(businessId, id) {
  return db.one('select * from transactions where id = $1 and business_id = $2', [id, businessId]);
}

// `retry` links a new attempt to a failed one: { retryOf, rootCheckoutId, attempt, retriedBy }.
async function initiateSTKPush({ phone, amount, accountRef, description, businessId, ghlLocationId, invoiceId, ghlInvoiceId, customerEmail, studentName: typedStudent = null, customerName = null, retry = null }) {
  const safeAmount = Math.floor(Number(amount));
  if (!Number.isInteger(safeAmount) || safeAmount < 1) {
    throw new Error('Amount must be a positive integer');
  }

  let parties = { transactionType: 'CustomerPayBillOnline', businessShortCode: config.shortcode, partyB: config.shortcode, accountReference: String(accountRef).slice(0, 12) };
  let passkey = config.passkey;

  let studentLabel = null;
  const biz = await getBusinessCredentials(businessId);
  if (biz) {
    if (!biz.isActive) throw new Error(`Business ${businessId} is not active`);
    // Who the payment is for: the invoice's students, else the name the payer
    // typed on the payment link. A Paybill with no fixed account number is
    // paid to the (first) student's name.
    let studentName = null;
    if (invoiceId) {
      const inv = await db.one('select students from invoices where id = $1 and business_id = $2', [invoiceId, businessId]);
      studentName = studentReference(inv) || null;
      studentLabel = invoiceStudents(inv) || null;
    }
    if (!studentLabel && typedStudent) {
      studentLabel = cleanStudentName(typedStudent) || null;
      studentName = studentLabel;
    }
    parties = stkParties(biz, { accountRef, studentName });
    if (biz.accountType !== 'till') accountRef = biz.accountNumber || parties.accountReference; // what the payer saw
    passkey = biz.passkey;
    console.log(`[Daraja] Using business credentials: ${businessId} shortcode=${parties.businessShortCode} type=${parties.transactionType}`);
  } else {
    // Every payment row belongs to a business (foreign key), so an unknown
    // business is refused before any prompt reaches the customer's phone.
    throw new Error(`Business ${businessId} not registered — cannot initiate payment`);
  }
  const shortcode = parties.businessShortCode;

  const normalizedPhone = sanitizePhone(phone);
  const token = await getAccessToken();
  const timestamp = generateTimestamp();
  const password = generatePassword(shortcode, passkey, timestamp);

  const payload = {
    BusinessShortCode: shortcode,
    Password: password,
    Timestamp: timestamp,
    TransactionType: parties.transactionType,
    Amount: safeAmount,
    PartyA: normalizedPhone,
    PartyB: parties.partyB,
    PhoneNumber: normalizedPhone,
    CallBackURL: withCallbackToken(config.callbackUrl),
    AccountReference: parties.accountReference,
    TransactionDesc: String(description).slice(0, 13),
  };

  let stkResponse;
  try {
    const response = await axios.post(
      `${config.baseUrl}/mpesa/stkpush/v1/processrequest`,
      payload,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    stkResponse = response.data;
  } catch (err) {
    const status = err.response?.status;
    const body = err.response?.data;
    console.error(`[Daraja] STK Push failed: HTTP ${status}`, JSON.stringify(body));
    throw new Error('STK Push request failed');
  }

  const { CheckoutRequestID, MerchantRequestID } = stkResponse;
  const maskedPhone = normalizedPhone.slice(-4).padStart(12, '*');

  // Record the attempt. Its id is the CheckoutRequestID, which is how the
  // callback finds it (no separate index needed).
  await insertTransaction(db, {
    id: CheckoutRequestID,
    merchantRequestId: MerchantRequestID,
    phone: maskedPhone,
    amount: safeAmount,
    accountRef,
    businessId,
    ghlLocationId: ghlLocationId || null,
    invoiceId: invoiceId || null,
    ghlInvoiceId: ghlInvoiceId || null,
    ghlContactId: null,
    customerEmail: customerEmail || null,
    studentName: studentLabel,
    customerName: customerName || null,
    // Full number, encrypted, only so the merchant can Retry this payment.
    phoneEnc: encrypt(normalizedPhone),
    retryOf: retry?.retryOf || null,
    rootCheckoutId: retry?.rootCheckoutId || CheckoutRequestID,
    attempt: retry?.attempt || 1,
    retriedBy: retry?.retriedBy || null,
    queryAttempts: 0,
    status: 'pending',
    source: 'stk_push',
  }, { returning: null });

  await auditEvent(businessId, 'stk_push_initiated', {
    checkoutRequestId: CheckoutRequestID,
    method: 'mpesa',
    amount: safeAmount,
    phone: maskedPhone,
    ghlInvoiceId: ghlInvoiceId || null,
    retryOf: retry?.retryOf || null,
    retriedBy: retry?.retriedBy || null,
  }, { success: true });

  console.log(
    `[Daraja] STK Push initiated: ${CheckoutRequestID} for ****${normalizedPhone.slice(-4)} KES ${safeAmount}`
  );

  return { success: true, checkoutRequestId: CheckoutRequestID, merchantRequestId: MerchantRequestID };
}

async function querySTKStatus(checkoutRequestId, { shortcode, passkey } = {}) {
  const resolvedShortcode = shortcode || config.shortcode;
  const resolvedPasskey = passkey || config.passkey;

  const token = await getAccessToken();
  const timestamp = generateTimestamp();
  const password = generatePassword(resolvedShortcode, resolvedPasskey, timestamp);

  try {
    const response = await axios.post(
      `${config.baseUrl}/mpesa/stkpush/v1/querystkstatus`,
      {
        BusinessShortCode: resolvedShortcode,
        Password: password,
        Timestamp: timestamp,
        CheckoutRequestID: checkoutRequestId,
      },
      { headers: { Authorization: `Bearer ${token}` } }
    );
    return response.data;
  } catch (err) {
    const status = err.response?.status;
    const code = err.response?.data?.errorCode;
    console.error(`[Daraja] STK status query failed: HTTP ${status} code ${code}`);
    throw new Error('STK status query failed');
  }
}

async function registerC2BUrl(businessId) {
  const biz = await getBusinessCredentials(businessId);
  if (!biz) throw new Error(`Business ${businessId} not found`);
  if (!biz.isActive) throw new Error(`Business ${businessId} is not active`);

  let baseUrl;
  try {
    const parsed = new URL(config.callbackUrl);
    baseUrl = `${parsed.protocol}//${parsed.host}`;
  } catch {
    throw new Error('Cannot derive base URL — check DARAJA_CALLBACK_URL is a valid URL');
  }

  const token = await getAccessToken();

  try {
    const response = await axios.post(
      `${config.baseUrl}/mpesa/c2b/v1/registerurl`,
      {
        ShortCode: biz.shortcode,
        ResponseType: 'Completed',
        ConfirmationURL: withCallbackToken(`${baseUrl}/api/mpesa/c2b-confirmation`),
        ValidationURL: withCallbackToken(`${baseUrl}/api/mpesa/c2b-validation`),
      },
      { headers: { Authorization: `Bearer ${token}` } }
    );
    console.log(`[Daraja] C2B RegisterURL OK: business=${businessId} shortcode=${biz.shortcode}`);
    return response.data;
  } catch (err) {
    const status = err.response?.status;
    const code = err.response?.data?.errorCode;
    console.error(`[Daraja] C2B RegisterURL failed: HTTP ${status} code ${code}`);
    throw new Error('C2B RegisterURL failed');
  }
}

async function findBusinessByLocationId(locationId) {
  if (!locationId) return null;
  try {
    const biz = await db.one('select * from businesses where ghl_location_id = $1 and is_active limit 1', [locationId]);
    return biz ? { ...biz, businessId: biz.id } : null;
  } catch (err) {
    console.error(`[Daraja] findBusinessByLocationId failed: ${err.message}`);
    return null;
  }
}

module.exports = { getAccessToken, getBusinessCredentials, initiateSTKPush, querySTKStatus, registerC2BUrl, getTransaction, findBusinessByLocationId };
