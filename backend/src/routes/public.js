// Public, unauthenticated pages linked from emails and SMS:
//   GET  /i/:invoiceId          short payment link (SMS) -> the checkout page
//   GET  /api/unsubscribe?t=…   "Stop reminders" confirmation page
//   POST /api/unsubscribe?t=…   confirm (form button, or one-click from the mail app)
//   POST /api/sms/optout?key=…  Africa's Talking opt-out notification
const express = require('express');
const crypto = require('crypto');
const { db } = require('../config/firebase');
const { queryRateLimit } = require('../middleware/rateLimiter');
const { readToken, setOptOut, smsOptOutRef } = require('../services/optOut');
const { payUrl } = require('../services/reminders');
const { audit } = require('../services/audit');
const { normalizeKePhone, maskPhone } = require('../lib/phone');

const router = express.Router();

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function page(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>
  :root{--forest:#0F3D2E;--lime:#C8F169;--ink:#14231C;--muted:#4A5A52;--cream:#F6F4EC;--card:#fff;--line:#E3E0D3}
  *{box-sizing:border-box}body{margin:0;background:var(--cream);color:var(--ink);font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
  main{max-width:440px;margin:0 auto;padding:48px 16px}
  .card{background:var(--card);border:1px solid var(--line);border-radius:24px;padding:28px}
  h1{font-size:24px;line-height:1.2;margin:0 0 12px}p{margin:0 0 16px;color:var(--muted)}
  button{min-height:48px;width:100%;border:0;border-radius:14px;background:var(--forest);color:var(--lime);font:700 16px/1 inherit;cursor:pointer}
  button:focus-visible{outline:3px solid var(--lime);outline-offset:2px}
  .ok{display:flex;gap:10px;align-items:center;font-weight:700;color:var(--forest)}
</style></head><body><main><div class="card">${body}</div><p style="text-align:center;margin-top:16px;font-size:13px">Secured by <strong>BiloPay</strong></p></main></body></html>`;
}

// Short link from SMS: same destination as the email's "Pay" button.
router.get('/i/:invoiceId', queryRateLimit, async (req, res) => {
  const id = req.params.invoiceId;
  if (!/^[A-Za-z0-9_-]{5,64}$/.test(id)) return res.status(404).send(page('Link not found', '<h1>Link not found</h1><p>Check the link in your message.</p>'));
  try {
    const snap = await db.collection('invoices').doc(id).get();
    if (!snap.exists) return res.status(404).send(page('Link not found', '<h1>Invoice not found</h1><p>This invoice may have been withdrawn. Contact the business that sent it.</p>'));
    const inv = { id: snap.id, ...snap.data() };
    res.setHeader('Cache-Control', 'no-store');
    return res.redirect(302, payUrl(inv.businessId, inv));
  } catch (e) {
    console.error(`[Route /i/:id] ${e.message}`);
    return res.status(500).send(page('Something went wrong', '<h1>Something went wrong</h1><p>Try the link again in a minute.</p>'));
  }
});

async function bizName(businessId) {
  const b = await db.collection('users').doc(businessId).get();
  return b.exists ? b.data().name || 'this business' : 'this business';
}

router.get('/api/unsubscribe', queryRateLimit, async (req, res) => {
  const t = readToken(req.query.t);
  res.setHeader('Cache-Control', 'no-store');
  if (!t) return res.status(400).send(page('Link not valid', '<h1>This link isn’t valid</h1><p>Use the “Stop reminders” link in the latest reminder email.</p>'));
  const name = esc(await bizName(t.businessId));
  // A button, not an automatic opt-out: mail scanners open links in emails.
  return res.send(page('Stop reminders', `<h1>Stop payment reminders?</h1>
<p>You won’t get reminder emails from <strong>${name}</strong> any more. You’ll still get invoices and receipts.</p>
<form method="post" action="/api/unsubscribe?t=${encodeURIComponent(req.query.t)}"><button type="submit">Stop reminders</button></form>`));
});

router.post('/api/unsubscribe', queryRateLimit, express.urlencoded({ extended: false, limit: '2kb' }), async (req, res) => {
  const t = readToken(req.query.t);
  if (!t) return res.status(400).send(page('Link not valid', '<h1>This link isn’t valid</h1>'));
  try {
    await setOptOut({ businessId: t.businessId, customerId: t.customerId, channel: t.channel, optedOut: true, source: 'customer_link' });
    await audit(t.businessId, 'customer.unsubscribed', { actor: { type: 'customer' }, req, target: { customerId: t.customerId }, meta: { channel: t.channel } });
    const name = esc(await bizName(t.businessId));
    return res.send(page('Reminders stopped', `<p class="ok"><span aria-hidden="true">✓</span> Done</p><h1>Reminders stopped</h1><p>You won’t get payment reminders from <strong>${name}</strong> by email. If this was a mistake, contact them to turn reminders back on.</p>`));
  } catch (e) {
    console.error(`[Route POST /unsubscribe] ${e.message}`);
    return res.status(500).send(page('Something went wrong', '<h1>Something went wrong</h1><p>Try again in a minute.</p>'));
  }
});

// Africa's Talking calls this when someone opts out of our sender ID.
// Configure the URL in the AT dashboard with ?key=<AT_OPTOUT_KEY>.
router.post('/api/sms/optout', express.urlencoded({ extended: false, limit: '4kb' }), async (req, res) => {
  const want = process.env.AT_OPTOUT_KEY || '';
  const got = String(req.query.key || '');
  if (!want || got.length !== want.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want))) return res.sendStatus(401);
  const phone = normalizeKePhone(req.body?.phoneNumber);
  if (!phone) return res.sendStatus(200);
  await smsOptOutRef(phone).set({ at: new Date(), source: 'africastalking', senderId: String(req.body?.senderId || '').slice(0, 20) }, { merge: true });
  console.log(`[SMS] Opt-out recorded for ${maskPhone(phone)}`);
  return res.sendStatus(200);
});

module.exports = router;
