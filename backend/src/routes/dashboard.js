const express = require('express');
const { db } = require('../config/firebase');
const { verifyFirebaseToken } = require('../middleware/auth');
const { queryRateLimit } = require('../middleware/rateLimiter');
const { buildDashboardStats } = require('../services/dashboardStats');

const router = express.Router();

// GET /api/dashboard/stats — read-only chart data for the signed-in merchant.
// Uses the exact query the dashboard uses for its hero card and table
// (users/{uid}/transactions, limit 20) so the numbers always agree.
router.get('/stats', queryRateLimit, verifyFirebaseToken, async (req, res) => {
  try {
    const snap = await db.collection('users').doc(req.user.uid)
      .collection('transactions').limit(20).get();
    const txns = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    res.json({ success: true, ...buildDashboardStats(txns) });
  } catch (err) {
    console.error(`[Dashboard] stats failed for ${req.user?.uid}: ${err.message}`);
    res.status(500).json({ success: false, error: 'Could not load chart data' });
  }
});

module.exports = router;
