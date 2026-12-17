// Dashboard reads (Row Level Security limits every query to the signed-in
// business). Rows come back camelCased, as the screens used them on Firestore.
import { supabase, camelRows, liveQuery } from './supabase';

function rows({ data, error }) {
  if (error) throw new Error(error.message);
  return camelRows(data);
}

const byBusiness = (businessId) => `business_id=eq.${businessId}`;

// The 20 newest payments that aren't archived failures: the same rows the
// backend's chart stats use (backend lib/txArchive.js ACTIVE_SQL). A failure
// archived and later confirmed by M-Pesa is a success again and shows here.
export async function fetchTransactions(businessId) {
  const base = () => supabase().from('transactions').select('*')
    .eq('business_id', businessId).order('created_at', { ascending: false }).limit(20);
  const res = await base().or('archived_at.is.null,status.not.in.(failed,timed_out)');
  // Database not migrated yet (no archived_at column): show every payment as before.
  if (res.error && /archived_at/.test(res.error.message || '')) return rows(await base());
  return rows(res);
}

// Newest 200 invoices, with the adjustment lists Firestore used to keep on each
// invoice: creditNotes, debitNotes (invoices adjusting this one) and
// creditsApplied (family credit used to pay it).
export async function fetchInvoices(businessId) {
  const invoices = rows(await supabase().from('invoices').select('*')
    .eq('business_id', businessId).order('created_at', { ascending: false }).limit(200));
  const ids = invoices.map((i) => i.id);
  if (!ids.length) return invoices;
  const [cns, dns, uses] = await Promise.all([
    supabase().from('credit_notes').select('id, invoice_id, credit_note_number, amount').in('invoice_id', ids).order('created_at').then(rows),
    supabase().from('invoices').select('id, related_invoice_id, invoice_number, total_amount').in('related_invoice_id', ids).order('created_at').then(rows),
    supabase().from('invoice_credit_applications').select('invoice_id, credit_note_id, credit_note_number, amount').in('invoice_id', ids).order('id').then(rows),
  ]);
  for (const inv of invoices) {
    inv.creditNotes = cns.filter((c) => c.invoiceId === inv.id).map((c) => ({ id: c.id, number: c.creditNoteNumber, amount: c.amount }));
    inv.debitNotes = dns.filter((d) => d.relatedInvoiceId === inv.id).map((d) => ({ id: d.id, number: d.invoiceNumber, amount: d.totalAmount }));
    inv.creditsApplied = uses.filter((u) => u.invoiceId === inv.id)
      .map((u) => ({ creditNoteId: u.creditNoteId, creditNoteNumber: u.creditNoteNumber, amount: u.amount }));
  }
  return invoices;
}

export async function fetchCustomers(businessId) {
  return rows(await supabase().from('customers').select('*').eq('business_id', businessId).limit(1000));
}

export async function fetchReminders(invoiceId) {
  return rows(await supabase().from('invoice_reminders').select('*')
    .eq('invoice_id', invoiceId).order('created_at', { ascending: false }).limit(20));
}

// ── Live versions (onData gets the full list each time something changes) ───
export const watchTransactions = (businessId, onData, onError) => liveQuery({
  name: 'transactions', watch: [{ table: 'transactions', filter: byBusiness(businessId) }],
  load: () => fetchTransactions(businessId), onData, onError,
});

// Credit notes and family credit always update the invoice row too, so
// watching invoices is enough to keep the adjustment lists current.
export const watchInvoices = (businessId, onData, onError) => liveQuery({
  name: 'invoices', watch: [{ table: 'invoices', filter: byBusiness(businessId) }],
  load: () => fetchInvoices(businessId), onData, onError,
});

export const watchCustomers = (businessId, onData, onError) => liveQuery({
  name: 'customers', watch: [{ table: 'customers', filter: byBusiness(businessId) }],
  load: () => fetchCustomers(businessId), onData, onError,
});

export const watchReminders = (invoiceId, onData, onError) => liveQuery({
  name: 'reminders', watch: [{ table: 'invoice_reminders', filter: `invoice_id=eq.${invoiceId}` }],
  load: () => fetchReminders(invoiceId), onData, onError,
});

// Recurring schedules come from the backend API (it shapes them for the
// screen); Realtime only says when to reload.
export const watchRecurring = (businessId, load, onData, onError) => liveQuery({
  name: 'recurring', watch: [{ table: 'recurring_schedules', filter: byBusiness(businessId) }],
  load, onData, onError,
});
