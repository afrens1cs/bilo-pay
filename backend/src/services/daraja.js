const axios = require('axios');
const { stkParties } = require('../lib/mpesaParties');
const NodeCache = require('node-cache');
const { config } = require('../config/daraja');
const { db } = require('../config/firebase');
const { sanitizePhone, withCallbackToken } = require('../middleware/mpesaSecurity');
const { FieldValue } = require('firebase-admin/firestore');
const { loadPasskey } = require('./businessCredentials');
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
  const nairobi = new Date(
    now.toLocaleString('en-US', { timeZone: 'Africa/Nairobi' })
  );
  const pad = (n) => String(n).padStart(2, '0');
  return (
    nairobi.getFullYear() +
    pad(nairobi.getMonth() + 1) +
    pad(nairobi.getDate()) +
    pad(nairobi.getHours()) +
    pad(nairobi.getMinutes()) +
    pad(nairobi.getSeconds())
  );
}

function generatePassword(shortcode, passkey, timestamp) {
  return Buffer.from(`${shortcode}${passkey}${timestamp}`).toString('base64');
}

// The business profile plus its decrypted Daraja passkey (backend use only:
// never send the result to a client as-is).
async function getBusinessCredentials(businessId) {
  if (!businessId) return null;
  try {
    const snap = await db.collection('users').doc(businessId).get();
    if (!snap.exists) return null;
    const biz = snap.data();
    return { ...biz, passkey: await loadPasskey(businessId, biz) };
  } catch (err) {
    console.error(`[Daraja] Failed to fetch credentials for business ${businessId}: ${err.message}`);
    return null;
  }
}

// Returns the sub-collection transaction ref for a given user/business + checkoutRequestId
function txRef(businessId, checkoutRequestId) {
  return db.collection('users').doc(businessId)
    .collection('transactions').doc(checkoutRequestId);
}

// `retry` links a new attempt to a failed one: { retryOf, rootCheckoutId, attempt, retriedBy }.
async function initiateSTKPush({ phone, amount, accountRef, description, businessId, ghlLocationId, invoiceId, ghlInvoiceId, customerEmail, retry = null }) {
  const safeAmount = Math.floor(Number(amount));
  if (!Number.isInteger(safeAmount) || safeAmount < 1) {
    throw new Error('Amount must be a positive integer');
  }

  let parties = { transactionType: 'CustomerPayBillOnline', businessShortCode: config.shortcode, partyB: config.shortcode, accountReference: String(accountRef).slice(0, 12) };
  let passkey = config.passkey;

  const biz = await getBusinessCredentials(businessId);
  if (biz) {
    if (!biz.isActive) throw new Error(`Business ${businessId} is not active`);
    parties = stkParties(biz, { accountRef });
    if (biz.accountType !== 'till' && biz.accountNumber) accountRef = biz.accountNumber; // stored as before
    passkey = biz.passkey;
    console.log(`[Daraja] Using business credentials: ${businessId} shortcode=${parties.businessShortCode} type=${parties.transactionType}`);
  } else if (config.env === 'production') {
    throw new Error(`Business ${businessId} not registered — cannot initiate payment in production`);
  } else {
    console.warn(`[Daraja] Business ${businessId} not in Firestore — using global sandbox credentials`);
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

  // Write transaction into the business sub-collection
  await txRef(businessId, CheckoutRequestID).set({
    checkoutRequestId: CheckoutRequestID,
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
    // Full number, encrypted, only so the merchant can Retry this payment.
    phoneEnc: encrypt(normalizedPhone),
    retryOf: retry?.retryOf || null,
    rootCheckoutId: retry?.rootCheckoutId || CheckoutRequestID,
    attempt: retry?.attempt || 1,
    retriedBy: retry?.retriedBy || null,
    queryAttempts: 0,
    status: 'pending',
    source: 'stk_push',
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });

  // Checkout index — lets the callback find the business quickly by CheckoutRequestID
  await db.collection('checkout_index').doc(CheckoutRequestID).set({ businessId });

  await db.collection('users').doc(businessId).collection('audit').add({
    event: 'stk_push_initiated',
    checkoutRequestId: CheckoutRequestID,
    businessId,
    method: 'mpesa',
    amount: safeAmount,
    phone: maskedPhone,
    ghlInvoiceId: ghlInvoiceId || null,
    retryOf: retry?.retryOf || null,
    retriedBy: retry?.retriedBy || null,
    timestamp: FieldValue.serverTimestamp(),
    success: true,
  });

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
    const snap = await db.collection('users')
      .where('ghlLocationId', '==', locationId)
      .where('isActive', '==', true)
      .limit(1)
      .get();
    if (snap.empty) return null;
    const doc = snap.docs[0];
    return { ...doc.data(), businessId: doc.id };
  } catch (err) {
    console.error(`[Daraja] findBusinessByLocationId failed: ${err.message}`);
    return null;
  }
}

module.exports = { getAccessToken, getBusinessCredentials, initiateSTKPush, querySTKStatus, registerC2BUrl, txRef, findBusinessByLocationId };
