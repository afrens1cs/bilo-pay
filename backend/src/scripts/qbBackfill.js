// QuickBooks catch-up for one school, after it connects QuickBooks.
//   npm run qb:backfill -- --business <businessId>            # dry run: lists what would be sent
//   npm run qb:backfill -- --business <businessId> --apply    # sends it
// Safe to re-run. Uses the Firebase project and QB keys in the environment, e.g.
//   railway run -e production -s Mpesa-intergration -- npm run qb:backfill -- --business X
require('dotenv').config();
const { runBackfill } = require('../services/qbBackfill');

const args = process.argv.slice(2);
const i = args.indexOf('--business');
const businessId = i >= 0 ? args[i + 1] : null;
const apply = args.includes('--apply');

if (!businessId) {
  console.error('Usage: npm run qb:backfill -- --business <businessId> [--apply]');
  process.exit(2);
}

console.log(`${apply ? 'Sending' : 'Dry run: would send'} QuickBooks catch-up for ${businessId}…`);
runBackfill(businessId, { apply })
  .then((r) => {
    if (!apply) console.log(`\n${r.steps} step(s) planned. Re-run with --apply to send them.`);
    else console.log(`\nDone: ${r.done}, failed: ${r.failed.length}, skipped after a failure: ${r.skipped}. ${r.failed.length ? 'Fix the cause and re-run; finished steps are not repeated.' : ''}`);
    process.exit(r.failed.length ? 1 : 0);
  })
  .catch((e) => { console.error(e.message); process.exit(2); });
