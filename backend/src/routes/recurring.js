// Recurring invoice schedules (dashboard, signed in).
const express = require('express');
const { verifyFirebaseToken } = require('../middleware/auth');
const { queryRateLimit } = require('../middleware/rateLimiter');
const { createSchedule, updateSchedule, deleteSchedule, colRef, RecurringError } = require('../services/recurring');
const { actorFrom } = require('../services/audit');

const router = express.Router();
const ID = /^[A-Za-z0-9]{10,40}$/;

const fail = (res, e, what) => {
  if (e instanceof RecurringError) return res.status(e.status).json({ success: false, error: e.message, fieldErrors: e.fieldErrors });
  console.error(`[Route /recurring] ${what}: ${e.message}`);
  return res.status(500).json({ success: false, error: `Couldn’t ${what}. Try again.` });
};

router.get('/', queryRateLimit, verifyFirebaseToken, async (req, res) => {
  try {
    const snap = await colRef(req.user.uid).limit(200).get();
    const schedules = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    return res.json({ success: true, schedules });
  } catch (e) { return fail(res, e, 'load your schedules'); }
});

router.post('/', queryRateLimit, verifyFirebaseToken, async (req, res) => {
  try {
    const s = await createSchedule({ businessId: req.user.uid, input: req.body || {}, actor: actorFrom(req), req });
    return res.json({ success: true, id: s.id, nextRunDate: s.nextRunDate });
  } catch (e) { return fail(res, e, 'save the schedule'); }
});

router.patch('/:id', queryRateLimit, verifyFirebaseToken, async (req, res) => {
  if (!ID.test(req.params.id)) return res.status(400).json({ success: false, error: 'Invalid schedule id' });
  try {
    const s = await updateSchedule({ businessId: req.user.uid, id: req.params.id, input: req.body || {}, actor: actorFrom(req), req });
    return res.json({ success: true, active: s.active, status: s.status, nextRunDate: s.nextRunDate });
  } catch (e) { return fail(res, e, 'update the schedule'); }
});

router.delete('/:id', queryRateLimit, verifyFirebaseToken, async (req, res) => {
  if (!ID.test(req.params.id)) return res.status(400).json({ success: false, error: 'Invalid schedule id' });
  try {
    await deleteSchedule({ businessId: req.user.uid, id: req.params.id, actor: actorFrom(req), req });
    return res.json({ success: true });
  } catch (e) { return fail(res, e, 'delete the schedule'); }
});

module.exports = router;
