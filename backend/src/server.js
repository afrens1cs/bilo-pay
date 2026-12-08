require('dotenv').config();

// Sentry must load before express so it can instrument it
const { Sentry, enabled: sentryEnabled, reportError } = require('./instrument');

// Dashboard sign-in tokens are verified against this Supabase project.
if (!process.env.SUPABASE_URL) {
  console.error('[Server] FATAL: SUPABASE_URL is not set');
  process.exit(1);
}

const { validate } = require('./config/daraja');
validate();

// Credentials encryption key: production refuses to start without it.
try { require('./lib/secretBox').assertConfigured(); } catch (e) {
  console.error(`[Server] FATAL: ${e.message}`);
  process.exit(1);
}

const express = require('express');
const path = require('path');
const fs = require('fs');
const mpesaRouter = require('./routes/mpesa');
const paymentRouter = require('./routes/payment');
const stripeRouter = require('./routes/stripe');
const ghlRouter = require('./routes/ghl');
const connectRouter = require('./routes/connect');
const quickbooksRouter    = require('./routes/quickbooks');
const invoicesRouter      = require('./routes/invoices');
const pesapalRouter       = require('./routes/pesapal');
const integrationsRouter  = require('./routes/integrations');
const dashboardRouter     = require('./routes/dashboard');
const businessRouter      = require('./routes/business');
const paymentsRouter      = require('./routes/payments');
const customersRouter     = require('./routes/customers');
const recurringRouter     = require('./routes/recurring');
const publicRouter        = require('./routes/public');
const reportsRouter       = require('./routes/reports');
const refundsRouter       = require('./routes/refunds');
const cron = require('node-cron');
const { runDailyReminders } = require('./services/reminders');
const { processQBQueue } = require('./services/qbSync');
const { processWebhookOutbox } = require('./services/webhookOutbox');
const { runReconciliation } = require('./services/reconciliation');
const { runStkReconciler } = require('./services/stkReconciler');
const { processDueCallbackEvents } = require('./services/mpesaCallbacks');
const { errorHandler } = require('./middleware/errorHandler');
const { runRecurring } = require('./services/recurring');

const app = express();

// Trust Railway/proxy for real client IPs
app.set('trust proxy', true);

// Payment page — app.use() required for Express 5 path matching
const paymentPageHtml = fs.readFileSync(
  path.join(__dirname, '..', 'public', 'index.html'),
  'utf8'
);
app.use((req, res, next) => {
  if (req.method === 'GET' && (req.path === '/' || req.path === '/pay')) {
    res.setHeader('Content-Type', 'text/html');
    return res.send(paymentPageHtml);
  }
  next();
});

// Static images for the payment page (public/assets only — nothing else in public/
// is exposed). Long cache: filenames change when an image changes.
app.use('/assets', express.static(path.join(__dirname, '..', 'public', 'assets'), {
  maxAge: '30d', immutable: true, index: false,
}));
app.use('/assets', (_req, res) => res.sendStatus(404));

// CSV invoice imports send the file as JSON text: a larger limit for those two
// routes only (the global parser below then skips the already-parsed body).
app.use('/api/invoices/import', express.json({ limit: '600kb' }));

// Capture raw body for Stripe webhook signature verification before JSON parsing
app.use(
  express.json({
    verify: (req, _res, buf) => {
      if (req.originalUrl === '/api/stripe/webhook') {
        req.rawBody = buf;
      }
    },
  })
);

// CORS — restrict origins in production
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, ngrok-skip-browser-warning');
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  next();
});

app.use('/api/mpesa', mpesaRouter);
app.use('/api/payment', paymentRouter);
app.use('/api/stripe', stripeRouter);
app.use('/api/ghl', ghlRouter);
app.use('/api/connect', connectRouter);
app.use('/api/quickbooks',   quickbooksRouter);
app.use('/api/invoices',     invoicesRouter);
app.use('/api/pesapal',      pesapalRouter);
app.use('/api/integrations', integrationsRouter);
app.use('/api/dashboard',    dashboardRouter);
app.use('/api/business',     businessRouter);
app.use('/api/payments',     paymentsRouter);
app.use('/api/customers',    customersRouter);
app.use('/api/recurring',    recurringRouter);
app.use('/api/reports',      reportsRouter);
app.use('/api/refunds',      refundsRouter);
app.use('/',                 publicRouter);   // /i/:id short links, /api/unsubscribe, /api/sms/optout

// Dev-only email previews (/dev/emails). Never mounted in production.
if (process.env.NODE_ENV !== 'production' && process.env.APP_ENV !== 'production') {
  app.use('/dev/emails', require('./routes/devEmails'));
}

// Report unhandled route errors to Sentry, then fall through to our handler
if (sentryEnabled) Sentry.setupExpressErrorHandler(app);

// Global error handler — never expose internals to client; malformed JSON
// is 400 and an oversized body 413 (middleware/errorHandler.js).
app.use(errorHandler);

const PORT = process.env.PORT || 3001;
const DARAJA_ENV = process.env.DARAJA_ENV || 'sandbox';

app.listen(PORT, () => {
  console.log(`BiloPay Payment Middleware running on port ${PORT} [${DARAJA_ENV}]`);
});

// Wraps a cron job so a crash is reported to Sentry and, when Sentry is on,
// a check-in tells Sentry the job ran (a missed or failed run raises an issue).
// Pass monitorOpts = false for frequent jobs that shouldn't get a Sentry monitor.
function cronJob(slug, schedule, timezone, fn, monitorOpts = {}) {
  const run = () => Promise.resolve().then(fn).catch((err) => {
    console.warn(`[Cron:${slug}] ${err.message}`);
    reportError(err, { job: slug });
    throw err;
  });
  const task = sentryEnabled && monitorOpts !== false
    ? () => Sentry.withMonitor(slug, run, {
        schedule: { type: 'crontab', value: schedule },
        timezone, checkinMargin: 5, maxRuntime: 30, ...monitorOpts,
      }).catch(() => {})
    : () => run().catch(() => {});
  cron.schedule(schedule, task, { timezone });
}

// Payment reminders (email + SMS) — hourly 08:00–18:00 Nairobi. Each reminder
// is claimed before it is sent, so later runs (or a restart) only pick up what
// an earlier run missed; nothing is sent twice.
let remindersRunning = false;
cronJob('daily-reminders', '0 8-18 * * *', 'Africa/Nairobi', async () => {
  if (remindersRunning) return;
  remindersRunning = true;
  try { await runDailyReminders(); } finally { remindersRunning = false; }
});

// Recurring invoices — hourly from 07:00 Nairobi (before the first reminder run).
// Deterministic invoice ids + compare-and-set: safe to run twice.
let recurringRunning = false;
cronJob('recurring-invoices', '0 7-20 * * *', 'Africa/Nairobi', async () => {
  if (recurringRunning) return;
  recurringRunning = true;
  try { await runRecurring(); } finally { recurringRunning = false; }
}, false);

// Retry failed QuickBooks syncs and school (Acuemevo) notifications every 5
// minutes. Also our heartbeat: the
// 'api-heartbeat' check-in proves the process is alive (Sentry's HTTP uptime
// checks refuse *.railway.app, so until we have our own domain this is it).
cronJob('api-heartbeat', '*/5 * * * *', 'UTC', () => Promise.all([processQBQueue(), processWebhookOutbox()]),
  { failureIssueThreshold: 2, recoveryThreshold: 1 }); // one blip (a redeploy) is not an outage

// Stuck STK pushes: every minute, ask M-Pesa about payments still pending
// 2+ minutes after they were sent (see services/stkReconciler.js). Safe if two
// instances run it at once. No Sentry monitor (errors are still reported).
let stkRunning = false;
cronJob('stk-reconciler', '* * * * *', 'UTC', async () => {
  if (stkRunning) return; // a slow run must not overlap the next minute's
  stkRunning = true;
  try { await runStkReconciler(); } finally { stkRunning = false; }
}, false);

// Stored Safaricom callbacks whose processing failed (or whose worker died):
// retry every minute with backoff (services/mpesaCallbacks.js). Recovers a
// payment even when the STK status query can't (sandbox 404.001.01).
let callbacksRunning = false;
cronJob('mpesa-callback-retry', '* * * * *', 'UTC', async () => {
  if (callbacksRunning) return;
  callbacksRunning = true;
  try {
    const stats = await processDueCallbackEvents();
    if (stats.due) console.log(`[MpesaCallback] retry run ${JSON.stringify(stats)}`);
  } finally { callbacksRunning = false; }
}, false);

// Daily payment reconciliation — 06:30 Nairobi time, before the school day.
// Read-only; reports to logs ([RECONCILE]), reconciliation_reports, RECONCILE_ALERT_EMAIL
// and, for critical findings, Sentry.
cronJob('daily-reconciliation', '30 6 * * *', 'Africa/Nairobi', async () => {
  const report = await runReconciliation();
  if (sentryEnabled && report.counts.critical > 0) {
    Sentry.withScope((scope) => {
      scope.setTag('job', 'daily-reconciliation');
      scope.setFingerprint(['reconciliation-critical']);
      scope.setExtras({ date: report.date, counts: report.counts, types: [...new Set(report.issues.map((i) => i.type))] });
      Sentry.captureMessage(`Reconciliation ${report.date}: ${report.counts.critical} critical issue(s)`, 'error');
    });
  }
});

module.exports = app;
