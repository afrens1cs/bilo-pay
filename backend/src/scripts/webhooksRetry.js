// Re-queue school (Acuemevo) payment notifications that gave up.
//   npm run webhooks:retry -- --id <outboxId>
//   npm run webhooks:retry -- --business <uid>
//   npm run webhooks:retry -- --all
// The 5-minute cron on the running server then delivers them (same delivery
// id as before, so the school's system dedupes anything it already received).
require('dotenv').config();
const { requeueFailed } = require('../services/webhookOutbox');

const args = process.argv.slice(2);
const val = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; };
const id = val('--id');
const businessId = val('--business');
if (!id && !businessId && !args.includes('--all')) {
  console.error('Usage: npm run webhooks:retry -- --id <outboxId> | --business <uid> | --all');
  process.exit(2);
}

requeueFailed({ id, businessId })
  .then((ids) => {
    console.log(ids.length ? `Re-queued ${ids.length}:\n${ids.join('\n')}` : 'Nothing to re-queue (no failed entries matched).');
    process.exit(0);
  })
  .catch((e) => { console.error(e.message); process.exit(2); });
