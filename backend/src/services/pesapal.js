const axios = require('axios');

const ENVS = {
  sandbox:    'https://cybqa.pesapal.com/pesapalv3',
  production: 'https://pay.pesapal.com/v3',
};

function baseUrl() {
  return ENVS[process.env.PESAPAL_ENV] || ENVS.sandbox;
}

// ── Token cache ───────────────────────────────────────────────────────────────

let _token  = null;
let _expiry = null;

async function getToken() {
  if (_token && _expiry && new Date() < _expiry) return _token;

  const res = await axios.post(
    `${baseUrl()}/api/Auth/RequestToken`,
    {
      consumer_key:    process.env.PESAPAL_CONSUMER_KEY,
      consumer_secret: process.env.PESAPAL_CONSUMER_SECRET,
    },
    { headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, timeout: 15000 },
  );

  if (res.data.error) throw new Error(`Pesapal auth failed: ${JSON.stringify(res.data.error)}`);

  _token  = res.data.token;
  // Refresh 5 minutes before actual expiry
  _expiry = new Date(new Date(res.data.expiryDate).getTime() - 5 * 60 * 1000);
  return _token;
}

// ── IPN registration cache ────────────────────────────────────────────────────

let _ipnId = null;

async function getIpnId(ipnUrl) {
  if (_ipnId) return _ipnId;

  const token = await getToken();
  const res = await axios.post(
    `${baseUrl()}/api/URLSetup/RegisterIPN`,
    { url: ipnUrl, ipn_notification_type: 'GET' },
    { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Content-Type': 'application/json' }, timeout: 15000 },
  );

  if (!res.data.ipn_id) throw new Error(`IPN registration failed: ${JSON.stringify(res.data)}`);
  _ipnId = res.data.ipn_id;
  console.log(`[Pesapal] IPN registered — id: ${_ipnId}`);
  return _ipnId;
}

// ── Submit order ──────────────────────────────────────────────────────────────

async function submitOrder({ merchantRef, amount, description, callbackUrl, ipnUrl, parentName, parentEmail, parentPhone }) {
  const token = await getToken();
  const ipnId = await getIpnId(ipnUrl);

  const [firstName, ...rest] = (parentName || 'Customer').trim().split(' ');
  const lastName = rest.join(' ') || firstName;

  const body = {
    id:               merchantRef,
    currency:         'KES',
    amount:           Number(amount),
    description:      String(description || 'Payment').slice(0, 100),
    callback_url:     callbackUrl,
    notification_id:  ipnId,
    billing_address: {
      email_address: parentEmail  || '',
      phone_number:  parentPhone  || '',
      first_name:    firstName,
      last_name:     lastName,
      country_code:  'KE',
    },
  };

  const res = await axios.post(
    `${baseUrl()}/api/Transactions/SubmitOrderRequest`,
    body,
    { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Content-Type': 'application/json' }, timeout: 20000 },
  );

  if (res.data.error) throw new Error(`Order submission failed: ${JSON.stringify(res.data.error)}`);

  return {
    orderTrackingId: res.data.order_tracking_id,
    merchantRef:     res.data.merchant_reference,
    redirectUrl:     res.data.redirect_url,
  };
}

// ── Get transaction status ────────────────────────────────────────────────────

async function getTransactionStatus(orderTrackingId) {
  const token = await getToken();
  const res = await axios.get(
    `${baseUrl()}/api/Transactions/GetTransactionStatus?orderTrackingId=${orderTrackingId}`,
    { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, timeout: 15000 },
  );
  return res.data;
}

// ── Merchant ref helpers ──────────────────────────────────────────────────────

// Format: "inv-<invoiceId>-<timestamp>"  or  "gen-<businessId>-<timestamp>"
function makeMerchantRef(invoiceId, businessId) {
  const ts = Date.now();
  return invoiceId ? `inv-${invoiceId}-${ts}` : `gen-${businessId}-${ts}`;
}

// Returns the Firestore invoiceId, or null for generic payments
function parseInvoiceId(merchantRef) {
  if (!merchantRef || !merchantRef.startsWith('inv-')) return null;
  return merchantRef.split('-')[1] || null;
}

module.exports = { getToken, submitOrder, getTransactionStatus, makeMerchantRef, parseInvoiceId };
