// Pure helpers for school-system integrations (Acuemevo): API keys, webhook
// signing and callback-URL safety checks. No I/O except DNS in isPublicHost.

const crypto = require('crypto');
const dns = require('dns').promises;
const net = require('net');

const API_KEY_PREFIX = 'bhk_';
const SIGNING_PREFIX = 'whsec_';

const randomToken = (bytes = 24) => crypto.randomBytes(bytes).toString('base64url');

// Inbound key: Acuemevo → BiloPay. Only its SHA-256 is stored.
function generateApiKey() { return API_KEY_PREFIX + randomToken(24); }
function hashKey(key) { return crypto.createHash('sha256').update(String(key)).digest('hex'); }
function looksLikeApiKey(token) { return typeof token === 'string' && token.startsWith(API_KEY_PREFIX) && token.length >= 20; }

// Outbound signing secret: BiloPay → Acuemevo notifications are HMAC-signed.
function generateSigningSecret() { return SIGNING_PREFIX + randomToken(24); }

// Signature over `${timestamp}.${rawBody}` (Stripe-style) so a captured request
// can't be replayed later with a fresh timestamp.
function signPayload(secret, timestamp, rawBody) {
  return 'v1=' + crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
}

function timingSafeEqualStr(a, b) {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(String(b ?? ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function last4(s) { return String(s || '').slice(-4); }

// ── Callback URL safety (SSRF) ──────────────────────────────────────────────
// We POST to a URL a customer typed in, so it must not reach our own network.

function isPrivateIp(ip) {
  const addr = String(ip || '').replace(/^\[|\]$/g, '');
  if (net.isIPv4(addr)) {
    const [a, b] = addr.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 ||
      (a === 169 && b === 254) ||              // link-local / cloud metadata
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||    // carrier-grade NAT
      a >= 224;                                // multicast / reserved
  }
  if (net.isIPv6(addr)) {
    const v = addr.toLowerCase();
    if (v === '::1' || v === '::') return true;
    if (v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80')) return true;
    const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateIp(mapped[1]);
    return false;
  }
  return true; // not an IP at all → treat as unsafe here
}

// Returns an error message, or null if the URL is acceptable to store.
function validateCallbackUrl(raw, { production = false } = {}) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch { return 'Enter a full URL, starting with https://'; }
  if (production && u.protocol !== 'https:') return 'The callback URL must use https://';
  if (!['https:', 'http:'].includes(u.protocol)) return 'The callback URL must start with https://';
  if (u.username || u.password) return 'Remove the username/password from the URL';
  if (String(raw).length > 500) return 'The callback URL is too long';
  const host = u.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return 'The callback URL must be a public address';
  }
  const bare = host.replace(/^\[|\]$/g, '');
  if (net.isIP(bare) && isPrivateIp(bare)) return 'The callback URL must be a public address';
  return null;
}

// At send time: the hostname must resolve only to public addresses (blocks
// DNS names that point at internal IPs).
async function isPublicHost(hostname) {
  const bare = hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(bare)) return !isPrivateIp(bare);
  try {
    const addrs = await dns.lookup(bare, { all: true });
    return addrs.length > 0 && addrs.every((a) => !isPrivateIp(a.address));
  } catch {
    return false;
  }
}

module.exports = {
  API_KEY_PREFIX, generateApiKey, hashKey, looksLikeApiKey,
  generateSigningSecret, signPayload, timingSafeEqualStr, last4,
  isPrivateIp, validateCallbackUrl, isPublicHost,
};
