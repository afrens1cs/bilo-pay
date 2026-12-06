-- Every successful M-Pesa payment must hold its receipt claim, so a late C2B
-- notice or a repeated STK result for the same receipt is recognised and not
-- recorded twice. Payments imported from Firestore (before receipt claims
-- existed there) came over without one. Additive and idempotent.
insert into public.mpesa_receipts (receipt_number, business_id, transaction_id, source, created_at)
select distinct on (t.receipt_number)
       t.receipt_number,
       t.business_id,
       t.id,
       case when t.source = 'c2b' then 'c2b' else 'stk' end,
       coalesce(t.completed_at, t.created_at)
  from public.transactions t
 where t.status = 'success'
   and t.source in ('stk_push', 'c2b')
   and t.receipt_number is not null
   and t.receipt_number <> ''
 order by t.receipt_number, coalesce(t.completed_at, t.created_at)
on conflict (receipt_number) do nothing;
