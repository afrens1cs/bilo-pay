// Sentry error monitoring. Must be required before express/http are loaded so
// the SDK can instrument them. No-op when SENTRY_DSN is unset (local dev, tests).
//
// Privacy: this service handles parent phone numbers, names, emails and M-Pesa
// receipts. We never send request bodies, cookies, headers or IPs, and scrub
// phone numbers / emails / tokens from every string that does leave.
require('dotenv').config();
const Sentry = require('@sentry/node');
const { isProduction } = require('./config/env');

const PHONE_RE = /(?:\+?254|\b0)(?:7|1)\d{8}\b/g;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const SECRET_QS_RE = /([?&](?:token|key|api_key|apikey|secret|password|code|state)=)[^&#\s]*/gi;

function scrub(value) {
  if (typeof value !== 'string') return value;
  return value
    .replace(SECRET_QS_RE, '$1[Filtered]')
    .replace(PHONE_RE, '[phone]')
    .replace(EMAIL_RE, '[email]');
}

function scrubDeep(obj, depth = 0) {
  if (obj == null || depth > 6) return obj;
  if (typeof obj === 'string') return scrub(obj);
  if (Array.isArray(obj)) return obj.map((v) => scrubDeep(v, depth + 1));
  if (typeof obj === 'object') {
    for (const k of Object.keys(obj)) obj[k] = scrubDeep(obj[k], depth + 1);
  }
  return obj;
}

// Log lines embed receipts, invoice numbers and doc ids; strip them so one
// failure mode is one Sentry issue rather than one issue per payment.
function normalizeForGrouping(msg) {
  return scrub(msg)
    .replace(/\b(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{6,}\b/g, '<id>')
    .replace(/\d+/g, '<n>')
    .slice(0, 200);
}

function beforeSend(event) {
  if (event.logger === 'console' && event.message) {
    event.fingerprint = ['console', normalizeForGrouping(event.message)];
  }
  if (event.request) {
    delete event.request.data;
    delete event.request.cookies;
    delete event.request.headers;
    if (event.request.url) event.request.url = scrub(event.request.url);
    if (event.request.query_string) event.request.query_string = '[Filtered]';
  }
  delete event.user;
  if (event.message) event.message = scrub(event.message);
  if (event.exception) scrubDeep(event.exception);
  if (event.breadcrumbs) scrubDeep(event.breadcrumbs);
  if (event.extra) scrubDeep(event.extra);
  if (event.contexts) scrubDeep(event.contexts);
  return event;
}

const enabled = Boolean(process.env.SENTRY_DSN);

if (enabled) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.SENTRY_ENVIRONMENT || (isProduction() ? 'production' : 'development'),
    release: process.env.RAILWAY_GIT_COMMIT_SHA || undefined,
    sendDefaultPii: false,
    tracesSampleRate: Number(process.env.SENTRY_TRACES_SAMPLE_RATE || 0),
    // Most money-path failures are caught and logged rather than thrown, so
    // console.error is our widest net. Grouping is fixed up in beforeSend.
    integrations: [Sentry.captureConsoleIntegration({ levels: ['error'] })],
    beforeSend,
    beforeSendTransaction: beforeSend,
    beforeBreadcrumb(crumb) {
      // console breadcrumbs carry our log lines, which mention phones and receipts
      if (crumb.message) crumb.message = scrub(crumb.message);
      if (crumb.data) scrubDeep(crumb.data);
      return crumb;
    },
  });
}

// Report an error caught in a background job (cron, queue) that would otherwise
// only reach the logs. Safe to call when Sentry is disabled.
function reportError(err, context = {}) {
  if (!enabled) return;
  Sentry.withScope((scope) => {
    if (context.job) scope.setTag('job', context.job);
    if (context.extra) scope.setExtras(context.extra);
    Sentry.captureException(err);
  });
}

module.exports = { Sentry, enabled, reportError, scrub, beforeSend, normalizeForGrouping };
