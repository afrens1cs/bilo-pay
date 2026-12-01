// Abuse protection for STK pushes: at most 3 prompts per phone number and 10
// per IP address in any 10 minutes. (The IP limit is higher because many
// Kenyan phones on mobile data share one public IP.) Counters live in
// Postgres (rate_limits, id <scope>_<hash>) so they survive restarts and work
// across instances; phone numbers and IPs are stored only as keyed hashes.
// Every block is logged (console + security_events) with a masked phone.
//
// Fails open: if the database is unreachable we let the payment through rather
// than stop parents paying, and log it.

const db = require('../config/db');
const { hashId } = require('../lib/secretBox');
const { sanitizePhone, getClientIP } = require('../middleware/mpesaSecurity');

const LIMITS = {
  phone: { max: Number(process.env.STK_LIMIT_PER_PHONE) || 3, windowMs: 10 * 60 * 1000 },
  ip:    { max: Number(process.env.STK_LIMIT_PER_IP) || 10, windowMs: 10 * 60 * 1000 },
};

const maskPhone = (p) => (p ? `•••• ${String(p).slice(-4)}` : null);

// Pure sliding-window step: returns { allowed, hits, retryAfterMs }.
function slide(hits, nowMs, { max, windowMs }) {
  const recent = (hits || []).filter((t) => t > nowMs - windowMs).sort((a, b) => a - b);
  if (recent.length >= max) {
    return { allowed: false, hits: recent, retryAfterMs: recent[0] + windowMs - nowMs };
  }
  return { allowed: true, hits: [...recent, nowMs], retryAfterMs: 0 };
}

async function hit(scope, value, nowMs = Date.now()) {
  const limit = LIMITS[scope];
  const id = `${scope}_${hashId(value, `rl-${scope}`)}`;
  return db.tx(async (c) => {
    // Make sure the row exists so FOR UPDATE serialises concurrent pushes.
    await c.query(`insert into rate_limits (id, scope, expire_at) values ($1, $2, now())
                   on conflict (id) do nothing`, [id, scope]);
    const row = await c.one('select hits from rate_limits where id = $1 for update', [id]);
    const r = slide(row.hits, nowMs, limit);
    if (r.allowed) {
      await c.update('rate_limits', { id }, {
        hits: r.hits, expireAt: new Date(nowMs + limit.windowMs), updatedAt: db.NOW,
      }, { returning: null });
    }
    return r;
  });
}

async function logBlock({ scope, phone, ip, businessId, route, retryAfterMs }) {
  console.warn(`[RateLimit] Blocked STK push (${scope}) phone=${maskPhone(phone) || '-'} business=${businessId || '-'} route=${route}`);
  try {
    await db.insert('security_events', {
      type: 'stk_rate_limited', scope, route,
      businessId: businessId || null,
      phoneMasked: maskPhone(phone),
      ipHash: ip ? hashId(ip, 'ip') : null,
      retryAfterSec: Math.ceil(retryAfterMs / 1000),
    }, { returning: null });
  } catch (e) {
    console.error(`[RateLimit] Could not log block: ${e.message}`);
  }
}

function friendlyMessage(scope, retryAfterMs) {
  const mins = Math.max(1, Math.ceil(retryAfterMs / 60000));
  const wait = `${mins} minute${mins === 1 ? '' : 's'}`;
  return scope === 'phone'
    ? `Too many payment prompts were sent to this phone. Please wait ${wait} and try again.`
    : `Too many payment attempts from this network. Please wait ${wait} and try again.`;
}

// Checks (and counts) one STK push. Returns null if allowed, else
// { status: 429, error, retryAfterSec }.
async function checkStkLimit({ phone, ip = null, businessId = null, route = '' }) {
  let normalized = null;
  try { normalized = sanitizePhone(String(phone || '')); } catch { /* invalid phone: the route rejects it */ }
  const checks = [];
  if (normalized) checks.push(['phone', normalized]);
  if (ip) checks.push(['ip', ip]);
  for (const [scope, value] of checks) {
    let r;
    try {
      r = await hit(scope, value);
    } catch (e) {
      console.error(`[RateLimit] ${scope} check failed, allowing: ${e.message}`);
      continue;
    }
    if (!r.allowed) {
      await logBlock({ scope, phone: normalized, ip, businessId, route, retryAfterMs: r.retryAfterMs });
      return { status: 429, error: friendlyMessage(scope, r.retryAfterMs), retryAfterSec: Math.ceil(r.retryAfterMs / 1000) };
    }
  }
  return null;
}

// Express middleware for public STK routes. `phoneField` is the body field.
function stkPushLimit(phoneField) {
  return async (req, res, next) => {
    const blocked = await checkStkLimit({
      phone: req.body?.[phoneField], ip: getClientIP(req), businessId: req.body?.businessId, route: req.originalUrl,
    });
    if (!blocked) return next();
    res.setHeader('Retry-After', String(blocked.retryAfterSec));
    return res.status(429).json({ success: false, error: blocked.error, retryAfter: blocked.retryAfterSec });
  };
}

module.exports = { stkPushLimit, checkStkLimit, slide, friendlyMessage, LIMITS };
