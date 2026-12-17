// Expenses and school terms (dashboard, signed in). Every call is scoped to
// the signed-in business (req.user.uid); ids from another business are 404.
const express = require('express');
const { verifyUserToken } = require('../middleware/auth');
const { merchantRateLimit } = require('../middleware/rateLimiter');
const { actorFrom } = require('../services/audit');
const svc = require('../services/expenses');
const { normDate } = require('../lib/expenseInput');

const router = express.Router();
const ID = /^[a-f0-9]{20}$/;

const fail = (res, e, what) => {
  if (e instanceof svc.ExpenseError) return res.status(e.status).json({ success: false, error: e.message, fieldErrors: e.fieldErrors });
  console.error(`[Route /expenses] ${what}: ${e.message}`);
  return res.status(500).json({ success: false, error: `Couldn’t ${what}. Try again.` });
};

router.use(merchantRateLimit, verifyUserToken);

// GET /api/expenses?from=&to=&category=&limit=&offset=
router.get('/', async (req, res) => {
  const q = req.query || {};
  const from = q.from ? normDate(q.from) : null;
  const to = q.to ? normDate(q.to) : null;
  if ((q.from && !from) || (q.to && !to)) return res.status(400).json({ success: false, error: 'Dates must look like 2026-12-17' });
  const category = typeof q.category === 'string' && q.category.length <= 60 ? q.category : null;
  try {
    return res.json({ success: true, ...(await svc.listExpenses(req.user.uid, { from, to, category, limit: q.limit, offset: q.offset })) });
  } catch (e) { return fail(res, e, 'load your expenses'); }
});

router.get('/categories', async (req, res) => {
  try { return res.json({ success: true, categories: await svc.categories(req.user.uid) }); } catch (e) { return fail(res, e, 'load categories'); }
});

router.get('/import/template', (_req, res) => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="bilopay-expenses-template.csv"');
  return res.send(svc.TEMPLATE_CSV);
});

router.post('/import/preview', (req, res) => {
  try { return res.json({ success: true, ...svc.previewExpenseImport(req.body?.csv) }); } catch (e) { return fail(res, e, 'read the file'); }
});

router.post('/import/commit', async (req, res) => {
  try {
    const r = await svc.commitExpenseImport({ businessId: req.user.uid, importId: req.body?.importId, csv: req.body?.csv, actor: actorFrom(req), req });
    return res.json({ success: true, ...r });
  } catch (e) { return fail(res, e, 'import the expenses'); }
});

// School terms: GET the list, PUT the whole list.
router.get('/terms', async (req, res) => {
  try { return res.json({ success: true, terms: await svc.listTerms(req.user.uid) }); } catch (e) { return fail(res, e, 'load your terms'); }
});
router.put('/terms', async (req, res) => {
  try {
    const terms = await svc.saveTerms({ businessId: req.user.uid, list: req.body?.terms, actor: actorFrom(req), req });
    return res.json({ success: true, terms });
  } catch (e) { return fail(res, e, 'save your terms'); }
});

router.post('/', async (req, res) => {
  try {
    const expense = await svc.createExpense({ businessId: req.user.uid, input: req.body || {}, actor: actorFrom(req), req });
    return res.status(201).json({ success: true, expense });
  } catch (e) { return fail(res, e, 'save the expense'); }
});

router.put('/:id', async (req, res) => {
  if (!ID.test(req.params.id)) return res.status(404).json({ success: false, error: 'Expense not found' });
  try {
    const expense = await svc.updateExpense({ businessId: req.user.uid, id: req.params.id, input: req.body || {}, actor: actorFrom(req), req });
    return res.json({ success: true, expense });
  } catch (e) { return fail(res, e, 'save the expense'); }
});

router.delete('/:id', async (req, res) => {
  if (!ID.test(req.params.id)) return res.status(404).json({ success: false, error: 'Expense not found' });
  try {
    await svc.deleteExpense({ businessId: req.user.uid, id: req.params.id, actor: actorFrom(req), req });
    return res.json({ success: true });
  } catch (e) { return fail(res, e, 'delete the expense'); }
});

module.exports = router;
