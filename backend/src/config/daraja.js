const env = process.env.DARAJA_ENV || 'sandbox';

const config = {
  consumerKey: process.env.DARAJA_CONSUMER_KEY,
  consumerSecret: process.env.DARAJA_CONSUMER_SECRET,
  shortcode: process.env.DARAJA_SHORTCODE,
  passkey: process.env.DARAJA_PASSKEY,
  callbackUrl: process.env.DARAJA_CALLBACK_URL,
  env,
  baseUrl:
    env === 'production'
      ? 'https://api.safaricom.co.ke'
      : 'https://sandbox.safaricom.co.ke',
};

// Consumer key/secret and callback URL are server-wide. DARAJA_SHORTCODE/PASSKEY
// are only the sandbox fallback: in production every payment uses the school's
// own shortcode/passkey from its business profile (an unregistered business is
// refused), so they are not required there and should be left unset.
const REQUIRED_VARS = ['DARAJA_CONSUMER_KEY', 'DARAJA_CONSUMER_SECRET', 'DARAJA_CALLBACK_URL'];
const SANDBOX_FALLBACK_VARS = ['DARAJA_SHORTCODE', 'DARAJA_PASSKEY'];
// Must be set in production — without it payment callbacks are rejected.
const REQUIRED_IN_PRODUCTION = ['MPESA_CALLBACK_TOKEN'];

function missingVars(vars = process.env) {
  const production = (vars.DARAJA_ENV || 'sandbox') === 'production';
  const required = production
    ? [...REQUIRED_VARS, ...REQUIRED_IN_PRODUCTION]
    : [...REQUIRED_VARS, ...SANDBOX_FALLBACK_VARS];
  return required.filter((v) => !vars[v]);
}

function validate() {
  const missing = missingVars();

  if (missing.length > 0) {
    if (env === 'production') {
      console.error(
        `[Daraja] FATAL: Missing required env vars in production: ${missing.join(', ')}`
      );
      process.exit(1);
    } else {
      console.warn(
        `[Daraja] WARNING: Missing env vars (sandbox mode — continuing): ${missing.join(', ')}`
      );
    }
  } else {
    console.log(`[Daraja] Config validated OK [${env}]`);
  }
}

module.exports = { config, validate, missingVars };
