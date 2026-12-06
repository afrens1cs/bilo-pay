-- Stripe payments move into public.transactions (source 'stripe'), so every
-- payment method is in one table. The backend writes Stripe rows there from
-- now on (services/stripePayments.js).
--
-- stripe_transactions.amount is in Stripe's minor units (KES 500.00 = 50000);
-- transactions.amount is in whole units, so it is converted. The raw value is
-- kept in provider_data.amountMinor. Phones are masked to the last 4 digits,
-- as for M-Pesa rows.

-- Safe to re-run: does nothing when stripe_transactions is already gone
-- (merged before, or a database that never had it).
do $$
declare
  left_behind integer;
begin
  if to_regclass('public.stripe_transactions') is null then
    raise notice 'stripe_transactions does not exist — nothing to merge';
    return;
  end if;

  execute $sql$
    insert into public.transactions (
      id, business_id, source, status, amount, paid_amount, currency, phone,
      receipt_number, customer_email, account_ref, ghl_location_id, ghl_contact_id,
      confirmed_by, provider_data, completed_at, created_at, updated_at
    )
    select s.id,
           s.business_id,
           'stripe',
           case s.status when 'succeeded' then 'success'
                         when 'failed'    then 'failed'
                         when 'canceled'  then 'failed'
                         else 'pending' end,
           s.amount / m.divisor,
           case when s.status = 'succeeded' then s.amount / m.divisor end,
           upper(s.currency),
           case when length(regexp_replace(coalesce(s.customer_phone, ''), '\D', '', 'g')) >= 4
                then '********' || right(regexp_replace(s.customer_phone, '\D', '', 'g'), 4) end,
           case when s.status = 'succeeded' then s.id end,
           s.customer_email,
           s.description,
           s.ghl_location_id,
           s.ghl_contact_id,
           case when s.status = 'succeeded' then 'stripe' end,
           jsonb_build_object('stripeAccountId', s.stripe_account_id, 'amountMinor', s.amount),
           s.completed_at,
           s.created_at,
           s.updated_at
      from public.stripe_transactions s
     cross join lateral (
       select case when lower(s.currency) in ('bif','clp','djf','gnf','jpy','kmf','krw','mga',
                                              'pyg','rwf','ugx','vnd','vuv','xaf','xof','xpf')
                   then 1 else 100 end as divisor
     ) m
     where s.business_id is not null
    on conflict (id) do nothing
  $sql$;

  -- Drop the old table only when every row made it across. A row whose
  -- business was deleted (business_id null) cannot be copied (transactions
  -- needs one), so in that case the table is kept for a manual look.
  execute $sql$
    select count(*)
      from public.stripe_transactions s
     where not exists (select 1 from public.transactions t where t.id = s.id and t.source = 'stripe')
  $sql$ into left_behind;

  if left_behind = 0 then
    drop table public.stripe_transactions;
  else
    raise warning 'stripe_transactions kept: % row(s) could not be moved into transactions', left_behind;
  end if;
end $$;
