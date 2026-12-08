import { getIdToken } from './supabase';

// Parse a backend response as JSON, turning non-JSON replies (e.g. a plain-text
// "Internal Server Error" or an HTML error page) into a readable Error instead
// of "Unexpected token ... is not valid JSON".
export async function readJson(res) {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    const snippet = text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
    throw new Error(`Server error (HTTP ${res.status})${snippet ? `: ${snippet}` : ''}`);
  }
}

const API_URL = process.env.NEXT_PUBLIC_PAYMENT_BASE_URL || '';

// Authenticated JSON call to the BiloPay backend. Throws with the server's
// friendly message when the request fails.
// `user` is kept for call-site compatibility; the token is the current session's.
export async function apiFetch(user, path, { method = 'GET', body } = {}) {
  const token = await getIdToken(user);
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'ngrok-skip-browser-warning': 'true',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await readJson(res);
  if (!res.ok || data.success === false) {
    const err = new Error(data.error || data.errors?.[0]?.msg || `Request failed (HTTP ${res.status})`);
    err.status = res.status;
    err.fieldErrors = data.fieldErrors || null; // { field: message } from server-side validation
    throw err;
  }
  return data;
}

// Saves the business's M-Pesa credentials on the server (the passkey is
// encrypted there and never sent back). Omit `passkey` to keep the saved one.
export function saveMpesaSettings(user, { shortcode, passkey, accountType, accountNumber, storeNumber }) {
  return apiFetch(user, '/api/business/mpesa', {
    method: 'PUT',
    body: { shortcode, accountType, accountNumber, storeNumber: accountType === 'till' ? (storeNumber || null) : null, ...(passkey ? { passkey } : {}) },
  });
}

// Downloads a report export (csv | xlsx | pdf) for a date range.
export async function downloadReport(user, format, { from, to }) {
  const token = await getIdToken(user);
  const res = await fetch(`${API_URL}/api/reports/export?${new URLSearchParams({ format, from, to })}`, {
    headers: { Authorization: `Bearer ${token}`, 'ngrok-skip-browser-warning': 'true' },
  });
  if (!res.ok) {
    const data = await readJson(res).catch(() => ({}));
    throw new Error(data.error || `Export failed (HTTP ${res.status})`);
  }
  const blob = await res.blob();
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '')?.[1] || `bilopay-report.${format}`;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
