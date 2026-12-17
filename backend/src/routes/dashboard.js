const express = require('express');
const db = require('../config/db');
const { verifyUserToken } = require('../middleware/auth');
const { merchantRateLimit } = require('../middleware/rateLimiter');
const { buildDashboardStats } = require('../services/dashboardStats');
const { countArchived } = require('../services/paymentArchive');
const { ACTIVE_SQL } = require('../lib/txArchive');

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

module.exports = router;
