// Dashboard routes: requires a Supabase Auth access token
// (`Authorization: Bearer <jwt>`). Sets req.user = { uid: businessId, email, authUserId }.
const { authenticate, AuthError } = require('../config/supabaseAuth');

async function verifyUserToken(req, res, next) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return res.status(401).json({ success: false, error: 'Unauthorized' });

  try {
    req.user = await authenticate(header.slice(7).trim());
    return next();
  } catch (e) {
    if (e instanceof AuthError) {
      return res.status(e.status).json({ success: false, error: e.status === 403 ? e.message : 'Unauthorized' });
    }
    console.error(`[auth] Token check failed: ${e.message}`);
    return res.status(503).json({ success: false, error: 'Temporarily unavailable, please retry' });
  }
}

module.exports = { verifyUserToken };
