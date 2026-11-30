const rateLimit = require('express-rate-limit');

// validate.trustProxy:false suppresses the express-rate-limit warning when
// app.set('trust proxy', true) is used (required on Railway/behind a reverse proxy)
const baseOptions = {
  windowMs: 60 * 1000,
  standardHeaders: true,
  legacyHeaders: false,
  validate: { trustProxy: false },
  message: { success: false, error: 'Too many requests — try again in a minute' },
};

const initiateRateLimit = rateLimit({ ...baseOptions, max: 5 });
const queryRateLimit = rateLimit({ ...baseOptions, max: 10 });
const paymentRateLimit = rateLimit({ ...baseOptions, max: 10 });

module.exports = { initiateRateLimit, queryRateLimit, paymentRateLimit };
