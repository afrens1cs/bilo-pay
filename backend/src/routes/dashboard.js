const express = require('express');
const db = require('../config/db');
const { verifyUserToken } = require('../middleware/auth');
const { merchantRateLimit } = require('../middleware/rateLimiter');
const { buildDashboardStats } = require('../services/dashboardStats');
const { countArchived } = require('../services/paymentArchive');
const { ACTIVE_SQL } = require('../lib/txArchive');
const { buildAnalytics, RANGES } = require('../lib/analytics');
const { loadAnalyticsRows } = require('../services/analyticsData');

const router = express.Router();

// GET /api/dashboard/stats — read-only chart data for the signed-in merchant.
// Uses the exact query the dashboard uses for its hero card and table
// (the business's 20 newest transactions, archived failures left out) so the
// numbers always agree. The archived failures are counted separately.
router.get('/stats', merchantRateLimit, verifyUserToken, async (req, res) => {
  try {
    const [txns, archivedCount] = await Promise.all([
      db.query(`select * from transactions where business_id = $1 and ${ACTIVE_SQL} order by created_at desc limit 20`, [req.user.uid]),
      countArchived(req.user.uid),
    ]);
    res.json({ success: true, ...buildDashboardStats(txns, { archivedCount }) });
  } catch (err) {
    console.error(`[Dashboard] stats failed for ${req.user?.uid}: ${err.message}`);
    res.status(500).json({ success: false, error: 'Could not load chart data' });
  }
});

// GET /api/dashboard/analytics?range=7d|30d|90d|1y — profitability analytics
// (collections, expenses, surplus, invoices, outcomes, projections), all
// calculated here in integer cents, Nairobi time. Read-only.
router.get('/analytics', merchantRateLimit, verifyUserToken, async (req, res) => {
  const range = String(req.query.range || '30d');
  if (!RANGES[range]) return res.status(400).json({ success: false, error: 'range must be 7d, 30d, 90d or 1y' });
  try {
    const rows = await loadAnalyticsRows(req.user.uid);
    res.setHeader('Cache-Control', 'private, no-store');
    return res.json({ success: true, ...buildAnalytics(rows, { range }) });
  } catch (err) {
    console.error(`[Dashboard] analytics failed for ${req.user?.uid}: ${err.message}`);
    return res.status(500).json({ success: false, error: 'Could not load your analytics' });
  }
});

module.exports = router;
