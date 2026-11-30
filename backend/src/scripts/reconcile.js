// On-demand reconciliation (same check the daily cron runs).
//   npm run reconcile                      # last 48 h, sends alert email if configured
//   npm run reconcile -- --hours 168 --no-alert
// Uses whichever Firebase project FIREBASE_SERVICE_ACCOUNT_JSON points at.
require('dotenv').config();
const { runReconciliation } = require('../services/reconciliation');

const args = process.argv.slice(2);
const hoursIdx = args.indexOf('--hours');
const windowHours = hoursIdx >= 0 ? Number(args[hoursIdx + 1]) : 48;
if (!Number.isFinite(windowHours) || windowHours <= 0) {
  console.error('--hours must be a positive number');
  process.exit(2);
}

runReconciliation({ windowHours, alert: !args.includes('--no-alert') })
  .then((r) => {
    console.log(JSON.stringify({ date: r.date, window: `${r.since} → ${r.ranAt}`, checked: r.checked, counts: r.counts }, null, 2));
    for (const i of r.issues) console.log(`- [${i.severity}] ${i.type}: ${i.detail}`);
    process.exit(r.counts.critical > 0 ? 1 : 0);
  })
  .catch((e) => { console.error(`Reconciliation failed: ${e.message}`); process.exit(2); });
