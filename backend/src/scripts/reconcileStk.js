// One pass of the stuck-payment reconciler (the server runs it every minute).
//   npm run reconcile:stk
require('dotenv').config();
const { runStkReconciler } = require('../services/stkReconciler');

runStkReconciler()
  .then((stats) => { console.log(JSON.stringify(stats)); process.exit(0); })
  .catch((e) => { console.error(`STK reconciler failed: ${e.message}`); process.exit(1); });
