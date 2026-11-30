const crypto = require('crypto');

// Safaricom callback security — two layers:
//
// 1. Secret token (PRIMARY). Every callback URL we hand Safaricom carries
//    ?token=<MPESA_CALLBACK_TOKEN>. Only Safaricom (and our server) know it, so a
//    forged "payment succeeded" request is rejected. Required in production.
//
// 2. Source-IP allowlist (SECONDARY). Safaricom publishes no official list and
//    Railway's proxy headers are not fully trustworthy (clients can prepend
//    X-Forwarded-For entries), so by default we only LOG mismatches
//    (MPESA_IP_CHECK=log). Once production logs confirm the real source IPs,
//    switch to MPESA_IP_CHECK=enforce. MPESA_IP_CHECK=off disables it.

// Community-documented Safaricom callback egress ranges (AS37061).
const SAFARICOM_RANGES = [
  { base: [196, 201, 212, 0], mask: 24 },
  { base: [196, 201, 213, 0], mask: 24 },
  { base: [196, 201, 214, 0], mask: 24 },
];

function ipToInt(ip) {
  return ip.split('.').reduce((acc, octet) => (acc << 8) + parseInt(octet, 10), 0) >>> 0;
}

function isIPv4(ip) {
  return /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(ip)
    && ip.split('.').every((o) => Number(o) <= 255);
}

function isInCidr(ip, { base, mask }) {
  const ipInt = ipToInt(ip);
  const baseInt = ipToInt(base.join('.'));
  const maskInt = (0xffffffff << (32 - mask)) >>> 0;
  return (ipInt & maskInt) === (baseInt & maskInt);
}

function isSafaricomIP(ip) {
  const v4 = String(ip || '').replace(/^::ffff:/, '');
  return isIPv4(v4) && SAFARICOM_RANGES.some((range) => isInCidr(v4, range));
}

// The address our edge proxy saw. Verified on Railway (2026-11-08): the edge
// OVERWRITES X-Real-IP with the true caller address (a client-sent X-Real-IP is
// discarded) and rebuilds X-Forwarded-For as "<caller>, <edge ip>". So X-Real-IP
// is authoritative here; the RIGHTMOST X-Forwarded-For fallback is only for
// other proxies (the leftmost entry can be caller-supplied, so is never used).
function getClientIP(req) {
  const realIp = req.headers['x-real-ip'];
  if (realIp) return String(realIp).trim();
  const forwarded = req.headers['x-forwarded-for'];
  if (forwarded) {
    const parts = String(forwarded).split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1];
  }
  return req.socket?.remoteAddress || req.ip;
}

function tokensMatch(given, expected) {
  const a = Buffer.from(String(given || ''));
  const b = Buffer.from(String(expected || ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Appends the callback token to a URL we register with Safaricom.
function withCallbackToken(url, token = process.env.MPESA_CALLBACK_TOKEN) {
  if (!token) return url;
  const u = new URL(url);
  u.searchParams.set('token', token);
  return u.toString();
}

function verifySafaricomCallback(req, res, next) {
  const env      = process.env.DARAJA_ENV || 'sandbox';
  const token    = process.env.MPESA_CALLBACK_TOKEN;
  const ipMode   = process.env.MPESA_IP_CHECK || 'log';
  const ip       = getClientIP(req);

  if (token) {
    if (!tokensMatch(req.query?.token, token)) {
      console.error(`[mpesaSecurity] Rejected callback with missing/invalid token from IP ${ip}`);
      return res.status(403).json({ error: 'Forbidden' });
    }
  } else if (env === 'production') {
    // Fail closed: never accept unauthenticated payment callbacks in production.
    console.error('[mpesaSecurity] MPESA_CALLBACK_TOKEN not set in production — rejecting callback');
    return res.status(403).json({ error: 'Forbidden' });
  }

  if (ipMode !== 'off' && !isSafaricomIP(ip)) {
    const chain = `x-real-ip=${req.headers['x-real-ip'] || '-'} xff=${req.headers['x-forwarded-for'] || '-'}`;
    if (ipMode === 'enforce' && env === 'production') {
      console.error(`[mpesaSecurity] Blocked callback from non-Safaricom IP ${ip} (${chain})`);
      return res.status(403).json({ error: 'Forbidden' });
    }
    console.warn(`[mpesaSecurity] Callback from non-Safaricom IP ${ip} allowed (mode=${ipMode}, env=${env}; ${chain})`);
  } else {
    console.log(`[mpesaSecurity] Callback accepted from IP ${ip}${ipMode === 'off' ? ' (IP check off)' : ' (Safaricom range)'}`);
  }

  next();
}

class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
  }
}

function sanitizePhone(phone) {
  if (!phone || typeof phone !== 'string') {
    throw new ValidationError('Phone number is required');
  }

  let normalized = phone.trim().replace(/\s+/g, '');

  if (normalized.startsWith('+254')) {
    normalized = '254' + normalized.slice(4);
  } else if (normalized.startsWith('0')) {
    normalized = '254' + normalized.slice(1);
  }

  // Must be exactly 12 digits starting with 2547 or 2541
  if (!/^254[71]\d{8}$/.test(normalized)) {
    throw new ValidationError(
      `Invalid Kenyan phone number: ${phone}. Expected format: 07XXXXXXXX, +2547XXXXXXXX, or 2547XXXXXXXX`
    );
  }

  return normalized;
}

module.exports = {
  verifySafaricomCallback, withCallbackToken, isSafaricomIP, getClientIP,
  sanitizePhone, ValidationError,
};
