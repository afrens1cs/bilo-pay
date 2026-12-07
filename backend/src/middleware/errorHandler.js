// Last-resort error handler: never exposes internals to the client.
//
// Request-body errors from express.json() are the client's fault and get their
// own status instead of 500: malformed JSON (and a bare `null`, which strict
// mode refuses) -> 400, body over the size limit -> 413, unsupported charset or
// encoding -> 415. Everything else is logged and answered 500.
const BODY_ERRORS = {
  'entity.parse.failed':      [400, 'Malformed JSON body'],
  'entity.too.large':         [413, 'Request body too large'],
  'charset.unsupported':      [415, 'Unsupported charset'],
  'encoding.unsupported':     [415, 'Unsupported content encoding'],
  'request.aborted':          [400, 'Request aborted'],
  'request.size.invalid':     [400, 'Request size did not match Content-Length'],
};

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, _next) {
  const known = err && BODY_ERRORS[err.type];
  if (known) {
    console.warn(`[Server] ${known[0]} on ${req.method} ${req.path}: ${err.type}`);
    if (res.headersSent) return;
    return res.status(known[0]).json({ success: false, error: known[1] });
  }
  console.error(`[Server] Unhandled error: ${err?.message}`);
  if (res.headersSent) return;
  res.status(500).json({ success: false, error: 'Internal server error' });
}

module.exports = { errorHandler };
