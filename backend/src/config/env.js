// Single source of truth for "are we in production?". APP_ENV is explicit;
// DARAJA_ENV=production also implies it, so a prod deploy can't forget one.
function isProduction() {
  return process.env.APP_ENV === 'production' || process.env.DARAJA_ENV === 'production';
}

module.exports = { isProduction };
