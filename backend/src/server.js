// Long-running server: the Express app (src/app.js) plus app.listen() and the
// scheduled jobs. Used by `npm start`, `npm run start:local`, Railway, etc.
const app = require('./app');
const { Sentry, enabled: sentryEnabled, reportError } = require('./instrument');
const cron = require('node-cron');
const { runDailyReminders } = require('./services/reminders');
const { processQBQueue } = require('./services/qbSync');
const { processWebhookOutbox } = require('./services/webhookOutbox');
const { runReconciliation } = require('./services/reconciliation');
const { runStkReconciler } = require('./services/stkReconciler');
const { processDueCallbackEvents } = require('./services/mpesaCallbacks');
const { runRecurring } = require('./services/recurring');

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
