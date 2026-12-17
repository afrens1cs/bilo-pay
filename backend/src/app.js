// The Express application: middleware and routes, no listener and no
// scheduled jobs. Shared by the long-running server (src/server.js, which adds
// app.listen() and the cron jobs) and the Netlify Function
// (netlify/functions/api.js).
require('dotenv').config();

// Sentry must load before express so it can instrument it
const { Sentry, enabled: sentryEnabled } = require('./instrument');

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
const expensesRouter      = require('./routes/expenses');
const { errorHandler } = require('./middleware/errorHandler');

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
app.use('/api/expenses/import', express.json({ limit: '600kb' }));

// Netlify Functions pass the body as a plain string (after our base64 decode in
// the function handler). Express's json() middleware only parses when there is
// no body object yet AND the stream has not been consumed. When serverless-http
// puts a string in req.body, json() sees it's already set and skips it. We
// detect that case and re-parse so req.body becomes a proper JS object.
app.use((req, _res, next) => {
  if (typeof req.body === 'string' && req.body.length > 0) {
    const ct = req.headers['content-type'] || '';
    if (ct.includes('application/json')) {
      try { req.body = JSON.parse(req.body); } catch { /* leave as string, json() will reject */ }
    }
  }
  next();
});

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
app.use('/api/expenses',     expensesRouter);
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

module.exports = app;
