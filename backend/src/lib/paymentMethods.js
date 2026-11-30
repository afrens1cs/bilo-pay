// Which payment methods a school can offer. Pure functions of env + business.

// Pesapal (card / bank) is usable on this server: keys present, and in
// production they must be LIVE keys — sandbox keys never take real payments.
function pesapalConfigured(env = process.env) {
  if (!env.PESAPAL_CONSUMER_KEY || !env.PESAPAL_CONSUMER_SECRET) return false;
  const prod = env.APP_ENV === 'production' || env.DARAJA_ENV === 'production'; // same rule as isProduction()
  if (prod && env.PESAPAL_ENV !== 'production') return false;
  return true;
}

// Card payments for one school: the server supports them AND the school has
// switched them on (Settings → Payment). Off by default.
function cardPaymentsAllowed(biz, env = process.env) {
  return pesapalConfigured(env) && biz?.cardPaymentsEnabled === true;
}

module.exports = { pesapalConfigured, cardPaymentsAllowed };
