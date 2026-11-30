const axios = require('axios');

const GHL_BASE_URL = 'https://services.leadconnectorhq.com';

function ghlHeaders() {
  return {
    Authorization: `Bearer ${process.env.GHL_PRIVATE_INTEGRATION_TOKEN}`,
    Version: '2021-07-28',
    'Content-Type': 'application/json',
  };
}

function handleAuthError(err, context) {
  const status = err.response?.status;
  const body = err.response?.data;
  if (status === 401 || status === 403) {
    console.error(`[GHL] Auth failed (${status}) — check GHL_PRIVATE_INTEGRATION_TOKEN scopes (context: ${context})`, JSON.stringify(body));
  } else {
    console.error(`[GHL] Error in ${context}: HTTP ${status} — ${err.message}`, JSON.stringify(body));
  }
}

async function findOrCreateContact({ phone, locationId }) {
  if (!phone) {
    console.error('[GHL] findOrCreateContact called with no phone — skipping');
    return null;
  }

  try {
    const searchRes = await axios.get(`${GHL_BASE_URL}/contacts/`, {
      headers: ghlHeaders(),
      params: { query: phone, locationId },
    });

    const contacts = searchRes.data?.contacts || [];
    if (contacts.length > 0) {
      console.log(`[GHL] Found existing contact: ${contacts[0].id}`);
      return contacts[0].id;
    }
  } catch (err) {
    handleAuthError(err, 'findOrCreateContact/search');
    return null;
  }

  try {
    const createRes = await axios.post(
      `${GHL_BASE_URL}/contacts/`,
      { phone, locationId, tags: ['bilohub-user'] },
      { headers: ghlHeaders() }
    );
    const contactId = createRes.data?.contact?.id;
    if (!contactId) {
      console.error(`[GHL] findOrCreateContact/create returned no contactId — phone=${phone} locationId=${locationId}`);
      return null;
    }
    console.log(`[GHL] Created new contact: ${contactId} phone=${phone}`);
    return contactId;
  } catch (err) {
    // GHL returns 400 with meta.contactId when a duplicate is detected — use that existing contact
    const existing = err.response?.data?.meta?.contactId;
    if (err.response?.status === 400 && existing) {
      console.log(`[GHL] Duplicate contact detected — using existing contactId: ${existing}`);
      return existing;
    }
    handleAuthError(err, 'findOrCreateContact/create');
    return null;
  }
}

// method: 'mpesa' | 'card'
async function updateContactPayment({ contactId, amount, accountRef, receiptNumber, locationId, method = 'mpesa' }) {
  if (!contactId) {
    console.warn('[GHL] updateContactPayment called with null contactId — skipping');
    return;
  }

  const tag = method === 'card' ? 'card-paid' : 'mpesa-paid';

  try {
    await axios.post(
      `${GHL_BASE_URL}/contacts/${contactId}/tags`,
      { tags: [tag] },
      { headers: ghlHeaders() }
    );
  } catch (err) {
    handleAuthError(err, `updateContactPayment/tags contactId=${contactId}`);
  }

  try {
    await axios.put(
      `${GHL_BASE_URL}/contacts/${contactId}`,
      {
        customFields: [
          { key: 'last_payment_method', field_value: method },
          { key: 'last_payment_amount', field_value: String(amount) },
          { key: 'last_payment_ref', field_value: String(accountRef) },
          { key: 'last_payment_receipt', field_value: String(receiptNumber) },
          { key: 'last_payment_date', field_value: new Date().toISOString() },
        ],
      },
      { headers: ghlHeaders() }
    );
    console.log(`[GHL] Contact ${contactId} updated — method=${method} amount=${amount}`);
  } catch (err) {
    handleAuthError(err, `updateContactPayment/customFields contactId=${contactId}`);
  }
}

async function createContactNote({ contactId, body }) {
  if (!contactId || !body) return;

  try {
    await axios.post(
      `${GHL_BASE_URL}/contacts/${contactId}/notes`,
      { body },
      { headers: ghlHeaders() }
    );
    console.log(`[GHL] Note created for contact ${contactId}`);
  } catch (err) {
    handleAuthError(err, `createContactNote contactId=${contactId}`);
  }
}

async function triggerGHLWorkflow({ contactId, workflowId }) {
  if (!contactId || !workflowId) return;

  try {
    await axios.post(
      `${GHL_BASE_URL}/contacts/${contactId}/workflow/${workflowId}`,
      { eventStartTime: new Date().toISOString() },
      { headers: ghlHeaders() }
    );
    console.log(`[GHL] Workflow ${workflowId} triggered for contact ${contactId}`);
  } catch (err) {
    handleAuthError(err, `triggerGHLWorkflow contactId=${contactId} workflowId=${workflowId}`);
  }
}

async function markInvoicePaid({ invoiceId, amount, receiptNumber, locationId }) {
  if (!invoiceId) {
    console.warn('[GHL] markInvoicePaid skipped — no invoiceId on transaction');
    return;
  }
  console.log(`[GHL] Marking invoice paid: invoiceId=${invoiceId} amount=${amount} receipt=${receiptNumber}`);
  try {
    const params = locationId ? { altId: locationId, altType: 'location' } : {};
    await axios.post(
      `${GHL_BASE_URL}/invoices/${invoiceId}/record-payment`,
      {
        mode: 'cash',
        amount: Number(amount),
        notes: `M-Pesa payment confirmed. Receipt: ${receiptNumber}`,
      },
      { headers: ghlHeaders(), params }
    );
    console.log(`[GHL] Invoice ${invoiceId} marked paid — amount=${amount} receipt=${receiptNumber}`);
  } catch (err) {
    handleAuthError(err, `markInvoicePaid invoiceId=${invoiceId}`);
  }
}

async function sendPaymentLink({ contactId, locationId, paymentUrl, amount, acceptsCard = false }) {
  if (!contactId || !paymentUrl) return;

  const mpesaUrl = `${paymentUrl}&method=mpesa`;
  const cardUrl  = `${paymentUrl}&method=card`;

  const cardButtonHtml = acceptsCard
    ? `<a href="${cardUrl}"
         style="display:inline-block;background:#2563eb;color:#fff;padding:12px 28px;border-radius:8px;text-decoration:none;font-weight:bold;margin:12px 0">
         Pay KES ${amount} via Card
       </a>
       <p style="color:#6b7280;font-size:13px;margin-top:4px">
         Pay with Visa or Mastercard. Secured by Stripe.
       </p>`
    : '';

  try {
    await axios.post(
      `${GHL_BASE_URL}/conversations/messages`,
      {
        type: 'Email',
        contactId,
        locationId,
        subject: 'Your Payment Link',
        html: `
          <div style="font-family:Arial,sans-serif;max-width:500px;margin:0 auto;padding:24px">
            <h2 style="color:#16a34a">Payment Request</h2>
            <p>You have an invoice of <strong>KES ${amount}</strong> due.</p>
            <p>Choose how you'd like to pay:</p>

            <div style="margin:16px 0">
              <a href="${mpesaUrl}"
                 style="display:inline-block;background:#16a34a;color:#fff;padding:12px 28px;border-radius:8px;text-decoration:none;font-weight:bold;margin:12px 0">
                Pay KES ${amount} via M-Pesa
              </a>
              <p style="color:#6b7280;font-size:13px;margin-top:4px">
                You will receive an M-Pesa STK push on your phone to complete the payment.
              </p>
            </div>

            ${cardButtonHtml}

            <p style="color:#9ca3af;font-size:12px;margin-top:32px;border-top:1px solid #e5e7eb;padding-top:16px">
              This payment link is for KES ${amount}. Contact us if you have any questions.
            </p>
          </div>
        `,
      },
      { headers: ghlHeaders() }
    );
    console.log(`[GHL] Payment link email sent to contact ${contactId} — acceptsCard=${acceptsCard}`);
  } catch (err) {
    handleAuthError(err, `sendPaymentLink contactId=${contactId}`);
  }
}

module.exports = { findOrCreateContact, updateContactPayment, createContactNote, triggerGHLWorkflow, markInvoicePaid, sendPaymentLink };
