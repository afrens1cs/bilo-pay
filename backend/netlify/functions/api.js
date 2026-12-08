// Netlify Function: the BiloPay Express API (src/app.js) behind serverless-http.
// netlify.toml rewrites every request that is not a static file here, so the
// app sees the original path (/api/mpesa/callback, /i/:id, /pay, ...).
//
// Only the HTTP app runs here. The scheduled jobs (STK reconciler, callback
// retry, reminders, ...) live in src/server.js and are not migrated yet.
const serverless = require('serverless-http');
const app = require('../../src/app');

const handler = serverless(app, {
  // A direct call to /.netlify/functions/api/<path> also reaches <path>.
  basePath: '/.netlify/functions/api',
  // Responses sent base64-encoded so their bytes survive the trip.
  binary: [
    'application/pdf',
    'application/octet-stream',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'image/*',
  ],
});

// serverless-http sets req.ip from requestContext.identity.sourceIp, which
// overrides Express's own lookup; left empty, every caller shares one undefined
// IP and the per-IP rate limits (express-rate-limit) stop working. Netlify puts
// the caller's address in x-nf-client-connection-ip, so fill it in from there.
function withSourceIp(event) {
  const headers = event.headers || {};
  const ip = headers['x-nf-client-connection-ip'] || headers['client-ip'];
  const identity = event.requestContext?.identity || {};
  if (!ip || identity.sourceIp) return event;
  return { ...event, requestContext: { ...event.requestContext, identity: { ...identity, sourceIp: ip } } };
}

// Netlify sends JSON POST bodies as base64-encoded strings. Decode them back
// to a plain string so Express's json() middleware can parse them correctly.
function withDecodedBody(event) {
  if (event.isBase64Encoded && event.body) {
    return {
      ...event,
      body: Buffer.from(event.body, 'base64').toString('utf8'),
      isBase64Encoded: false,
    };
  }
  return event;
}

exports.handler = async (event, context) =>
  handler(withDecodedBody(withSourceIp(event)), context);

// src/services/email.js loads the compiled templates (emails/dist/index.cjs,
// added through included_files) by path at runtime, so the bundler never sees
// what they require. Naming those modules here gets them packaged. Never called.
// eslint-disable-next-line no-unused-vars
function packageTemplateDependencies() {
  require('react');
  require('react/jsx-runtime');
  require('@react-email/components');
  require('@react-email/render');
}
