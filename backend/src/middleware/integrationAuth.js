// Auth for endpoints a school system (Acuemevo) OR the dashboard can call.
//
// Accepted, in order:
//  1. A per-school API key  `Authorization: Bearer bhk_…`  — the key decides
//     which business the request acts for; a different body.businessId is refused.
//  2. A dashboard Supabase Auth token — body.businessId must equal the user's business id.
//  3. NON-PRODUCTION ONLY: the legacy shared ACUEMEVO_WEBHOOK_SECRET (mock school),
//     or no auth at all when that secret isn't set (local dev).
// Production fails closed: anything else is 401.

const { authenticate, AuthError } = require('../config/supabaseAuth');
const { isProduction } = require('../config/env');
const { looksLikeApiKey, timingSafeEqualStr } = require('../lib/integrationKeys');
const { resolveApiKey } = require('../services/integrations');

function deny(res, status, error) {
  return res.status(status).json({ success: false, error });
}

async function integrationOrUserAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  req.body = req.body || {};

  // 1. Per-school API key
  if (looksLikeApiKey(token)) {
    let found = null;
    try { found = await resolveApiKey(token); } catch (e) {
      console.error(`[integrationAuth] Key lookup failed: ${e.message}`);
      return deny(res, 503, 'Temporarily unavailable, please retry');
    }
    if (!found) return deny(res, 401, 'Invalid API key');
    if (req.body.businessId && req.body.businessId !== found.businessId) {
      return deny(res, 403, 'This API key belongs to a different business');
    }
    req.body.businessId = found.businessId;
    req.integration = found;
    return next();
  }

  const legacySecret = process.env.ACUEMEVO_WEBHOOK_SECRET;

  // 3a. Legacy shared secret — dev/demo only
  if (!isProduction() && legacySecret && token && timingSafeEqualStr(token, legacySecret)) {
    req.integration = { businessId: req.body.businessId, provider: 'acuemevo', legacy: true };
    return next();
  }

  // 2. Dashboard sign-in token
  if (token) {
    try {
      const user = await authenticate(token);
      if (req.body.businessId && user.uid !== req.body.businessId) return deny(res, 403, 'Forbidden');
      req.user = user;
      return next();
    } catch (e) {
      if (!(e instanceof AuthError)) {
        console.error(`[integrationAuth] Token check failed: ${e.message}`);
        return deny(res, 503, 'Temporarily unavailable, please retry');
      }
      /* not a valid dashboard token: fall through */
    }
  }

  // 3b. Local dev with no secret configured
  if (!isProduction() && !legacySecret) return next();

  return deny(res, 401, 'Unauthorized');
}

module.exports = { integrationOrUserAuth };
