// Phase 2: links every existing invoice to a customer (invoices.customerId)
// and builds users/{uid}/customers/{id} with totals. Reminder rules saved
// before SMS existed need no change (no `channels` means email only).
// Safe to run any number of times: ids are deterministic and totals are
// recomputed from the invoices, not incremented.
const { customerIdFor, recomputeCustomer } = require('../src/services/customers');

module.exports = {
  description: 'Create customers from existing invoices',
  async up({ db, log }) {
    let linked = 0;
    const touched = new Set();
    let last = null;
    for (;;) {
      let q = db.collection('invoices').orderBy('__name__').limit(400);
      if (last) q = q.startAfter(last);
      const snap = await q.get();
      if (snap.empty) break;
      const batch = db.batch();
      let writes = 0;
      for (const d of snap.docs) {
        const inv = d.data();
        if (!inv.businessId) continue;
        const id = customerIdFor(inv.businessId, inv);
        if (!id) continue;
        touched.add(`${inv.businessId}/${id}`);
        if (inv.customerId !== id) { batch.update(d.ref, { customerId: id }); writes++; linked++; }
      }
      if (writes) await batch.commit();
      last = snap.docs[snap.docs.length - 1];
    }
    for (const key of touched) {
      const [businessId, customerId] = key.split('/');
      await recomputeCustomer(businessId, customerId);
    }
    log(`linked ${linked} invoice(s); ${touched.size} customer(s) up to date`);
  },
};
