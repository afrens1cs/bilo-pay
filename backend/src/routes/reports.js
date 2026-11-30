// Reports and exports (dashboard, signed in).
//   GET /api/reports/summary?from=YYYY-MM-DD&to=YYYY-MM-DD
//   GET /api/reports/export?format=csv|xlsx|pdf&from=…&to=…
const express = require('express');
const { verifyFirebaseToken } = require('../middleware/auth');
const { queryRateLimit } = require('../middleware/rateLimiter');
const { getReport, ReportError } = require('../services/reports');
const { toCsv, toXlsx, toPdf } = require('../services/reportExports');
const { audit, actorFrom } = require('../services/audit');

const router = express.Router();
const SCREEN_ROWS = 1000;

router.get('/summary', queryRateLimit, verifyFirebaseToken, async (req, res) => {
  try {
    const r = await getReport(req.user.uid, { from: req.query.from, to: req.query.to });
    return res.json({ success: true, ...r, payments: r.payments.slice(0, SCREEN_ROWS), paymentsShown: Math.min(SCREEN_ROWS, r.payments.length), paymentsTotal: r.payments.length });
  } catch (e) {
    if (e instanceof ReportError) return res.status(e.status).json({ success: false, error: e.message });
    console.error(`[Route /reports/summary] ${e.message}`);
    return res.status(500).json({ success: false, error: 'Couldn’t build the report. Try again.' });
  }
});

const FORMATS = {
  csv:  { type: 'text/csv; charset=utf-8', ext: 'csv', build: async (r) => Buffer.from(toCsv(r), 'utf8') },
  xlsx: { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ext: 'xlsx', build: async (r) => toXlsx(r) },
  pdf:  { type: 'application/pdf', ext: 'pdf', build: (r) => toPdf(r) },
};

router.get('/export', queryRateLimit, verifyFirebaseToken, async (req, res) => {
  const f = FORMATS[req.query.format];
  if (!f) return res.status(400).json({ success: false, error: 'Format must be csv, xlsx or pdf' });
  try {
    const r = await getReport(req.user.uid, { from: req.query.from, to: req.query.to });
    const body = await f.build(r);
    await audit(req.user.uid, 'report.exported', { actor: actorFrom(req), req, meta: { format: req.query.format, from: r.range.from, to: r.range.to, rows: r.payments.length } });
    res.setHeader('Content-Type', f.type);
    res.setHeader('Content-Disposition', `attachment; filename="bilopay-${r.range.from}-to-${r.range.to}.${f.ext}"`);
    res.setHeader('Cache-Control', 'no-store');
    return res.send(body);
  } catch (e) {
    if (e instanceof ReportError) return res.status(e.status).json({ success: false, error: e.message });
    console.error(`[Route /reports/export] ${e.message}`);
    return res.status(500).json({ success: false, error: 'Couldn’t create the file. Try again.' });
  }
});

module.exports = router;
