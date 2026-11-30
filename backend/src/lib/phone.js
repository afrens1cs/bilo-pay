// Kenyan phone numbers. Pure helpers; never log the full number — use maskPhone.

// '0712 345 678', '+254712345678', '254712345678', '712345678' -> '254712345678'.
// Returns null when it isn't a valid Kenyan mobile (07xx / 01xx).
function normalizeKePhone(raw) {
  if (raw == null) return null;
  let p = String(raw).trim().replace(/[\s\-().]/g, '');
  if (!p) return null;
  if (p.startsWith('+')) p = p.slice(1);
  if (/^0[17]\d{8}$/.test(p)) p = `254${p.slice(1)}`;
  else if (/^[17]\d{8}$/.test(p)) p = `254${p}`;
  return /^254[17]\d{8}$/.test(p) ? p : null;
}

const maskPhone = (p) => (p ? `•••• ${String(p).slice(-4)}` : null);

module.exports = { normalizeKePhone, maskPhone };
