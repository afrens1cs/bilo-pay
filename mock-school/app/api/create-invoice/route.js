// Server-side proxy → keeps BILOHUB_WEBHOOK_SECRET out of the browser.
// The page POSTs here; this creates (POST) or revises (PATCH) the BiloPay
// invoice with the bearer secret.

import dns from 'node:dns';

// Prefer IPv4 — some networks can't route IPv6 to the BiloPay host, which makes
// fetch hang/time out. Harmless where IPv6 works.
dns.setDefaultResultOrder('ipv4first');

export const runtime = 'nodejs';

export async function POST(request) {
  const apiUrl     = process.env.BILOHUB_API_URL;
  const secret     = process.env.BILOHUB_WEBHOOK_SECRET;
  const businessId = process.env.BILOHUB_BUSINESS_ID;

  if (!apiUrl || !secret || !businessId) {
    return Response.json(
      { success: false, error: 'Server not configured — missing BILOHUB_* env vars.' },
      { status: 500 },
    );
  }

  let form;
  try {
    form = await request.json();
  } catch {
    return Response.json({ success: false, error: 'Invalid request body.' }, { status: 400 });
  }

  const payload = {
    businessId,
    parentName:  form.parentName,
    parentEmail: form.parentEmail,
    parentPhone: form.parentPhone || undefined,
    students:    Array.isArray(form.students) ? form.students.map((studentName) => ({ studentName })) : undefined,
    lineItems:   Array.isArray(form.lineItems) ? form.lineItems : [],
  };

  // An unpaid invoice already exists → revise it (BiloPay re-emails the parent)
  // instead of issuing a second invoice. Otherwise create a new one.
  const editing = typeof form.invoiceId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(form.invoiceId);
  const url = editing ? `${apiUrl}/api/invoices/${form.invoiceId}` : `${apiUrl}/api/invoices/create`;
  if (!editing) {
    payload.acuemevoRef = form.reference || undefined;
    payload.totalAmount = form.totalAmount;
  }

  try {
    const res  = await fetch(url, {
      method:  editing ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
      body:    JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));

    // On success, build the BiloPay payment-page URL so the parent can be sent
    // straight to the M-Pesa STK-push screen (same link the invoice email uses).
    if (res.ok && data.success && data.invoiceId) {
      const params = new URLSearchParams({
        businessId,
        invoiceId:   data.invoiceId,
        amount:      String(form.totalAmount),
        description: data.invoiceNumber || '',
        email:       form.parentEmail || '',
      });
      if (form.parentPhone) params.set('phone', form.parentPhone);
      data.paymentUrl = `${apiUrl}/pay?${params.toString()}`;
      data.invoiceUrl = `${apiUrl}/api/invoices/${data.invoiceId}/pdf`;
    }

    return Response.json(data, { status: res.status });
  } catch (e) {
    return Response.json(
      { success: false, error: `Could not reach BiloPay: ${e.message}` },
      { status: 502 },
    );
  }
}
