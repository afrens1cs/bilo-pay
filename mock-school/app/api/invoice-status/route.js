// Server-side proxy to BiloPay's public invoice lookup, so the Billing tab can
// poll payment status without CORS issues. Returns only status fields.

import dns from 'node:dns';

dns.setDefaultResultOrder('ipv4first');

export const runtime = 'nodejs';

export async function GET(request) {
  const apiUrl = process.env.BILOHUB_API_URL;
  const id = new URL(request.url).searchParams.get('id');
  if (!apiUrl) return Response.json({ success: false, error: 'BILOHUB_API_URL not set' }, { status: 500 });
  if (!id || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    return Response.json({ success: false, error: 'Invalid invoice id' }, { status: 400 });
  }

  try {
    const res = await fetch(`${apiUrl}/api/invoices/${id}`, { cache: 'no-store' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) return Response.json({ success: false }, { status: res.status });
    return Response.json({
      success: true,
      invoiceNumber: data.invoiceNumber,
      status: data.status,
      amountDue: data.amountDue,
      amountPaid: data.amountPaid,
      creditApplied: data.creditApplied || 0,
    });
  } catch (e) {
    return Response.json({ success: false, error: e.message }, { status: 502 });
  }
}
