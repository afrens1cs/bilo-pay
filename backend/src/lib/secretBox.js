// Encryption at rest for merchants' M-Pesa credentials (and the full payer
// phone kept for Retry). AES-256-GCM, Node's built-in crypto, no I/O.
//
//   CREDENTIALS_ENC_KEYS="k2:<base64 32 bytes>,k1:<base64 32 bytes>"
//
// The FIRST key encrypts; any listed key decrypts, so a key is rotated by
// prepending a new one and running `npm run migrate` (re-encrypts with it).
// Generate a key: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
//
// Ciphertext format: "<keyId>:<iv b64url>:<tag b64url>:<data b64url>".
// Outside production a fixed dev key is used when none is set (with a warning);
// in production a missing key stops the server at startup (see assertConfigured).

const crypto = require('crypto');
const { isProduction } = require('../config/env');

const DEV_KEY = { id: 'dev', key: crypto.createHash('sha256').update('bilopay-dev-only-key').digest() };
let warned = false;

function parseKeys(raw = process.env.CREDENTIALS_ENC_KEYS) {
  if (!raw || !String(raw).trim()) return [];
  return String(raw).split(',').map((part) => {
    const [id, b64] = part.trim().split(':');
    const key = Buffer.from(b64 || '', 'base64');
    if (!id || !/^[A-Za-z0-9_-]{1,20}$/.test(id) || key.length !== 32) {
      throw new Error('CREDENTIALS_ENC_KEYS must be "id:<base64 of 32 bytes>[,id:...]"');
    }
    return { id, key };
  });
}

function keyring() {
  const keys = parseKeys();
  if (keys.length) return keys;
  if (isProduction()) throw new Error('CREDENTIALS_ENC_KEYS is not set');
  if (!warned) { console.warn('[secretBox] CREDENTIALS_ENC_KEYS not set: using the insecure dev key'); warned = true; }
  return [DEV_KEY];
}

// Call at startup so production fails fast instead of on the first payment.
function assertConfigured() { keyring(); }

function currentKeyId() { return keyring()[0].id; }

function encrypt(plaintext) {
  if (plaintext == null) return null;
  const { id, key } = keyring()[0];
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  return [id, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), data.toString('base64url')].join(':');
}

function decrypt(box) {
  if (box == null) return null;
  const [id, iv, tag, data] = String(box).split(':');
  const entry = keyring().find((k) => k.id === id);
  if (!entry || !iv || !tag || data == null) throw new Error(`Cannot decrypt: unknown key "${id}" or malformed value`);
  const decipher = crypto.createDecipheriv('aes-256-gcm', entry.key, Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
}

const keyIdOf = (box) => (box ? String(box).split(':')[0] : null);

// Stable, non-reversible id for a phone number or IP (rate limits, logs).
// Keyed from the oldest configured key, so rotating keys doesn't reset limits.
function hashId(value, purpose = 'id') {
  const ring = keyring();
  const base = ring[ring.length - 1].key;
  return crypto.createHmac('sha256', base).update(`${purpose}:${String(value)}`).digest('hex').slice(0, 32);
}

module.exports = { encrypt, decrypt, keyIdOf, currentKeyId, hashId, assertConfigured, parseKeys };
