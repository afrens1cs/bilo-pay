const express = require('express');
const db = require('../config/db');
const { verifyFirebaseToken } = require('../middleware/auth');
const { queryRateLimit } = require('../middleware/rateLimiter');
const { buildDashboardStats } = require('../services/dashboardStats');

const router = express.Router();

// GET /api/dashboard/stats — read-only chart data for the signed-in merchant.
// Uses the exact query the dashboard uses for its hero card and table
// (the business's 20 newest transactions) so the numbers always agree.
router.get('/stats', queryRateLimit, verifyFirebaseToken, async (req, res) => {
  try {
    const txns = await db.query(
      'select * from transactions where business_id = $1 order by created_at desc limit 20', [req.user.uid]);
    res.json({ success: true, ...buildDashboardStats(txns) });
  } catch (err) {
    console.error(`[Dashboard] stats failed for ${req.user?.uid}: ${err.message}`);
    res.status(500).json({ success: false, error: 'Could not load chart data' });
  }
});

module.exports = router;
