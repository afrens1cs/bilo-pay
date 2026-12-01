-- BiloPay: initial Postgres schema (Firestore -> Supabase migration, phase 1).
--
-- Conventions
--  * Ids are TEXT and keep their Firestore values (business ids are Firebase
--    UIDs; transaction ids are M-Pesa CheckoutRequestID / TransID; ledger and
--    outbox ids are idempotency keys). Nothing external breaks on cut-over:
--    payment links, Acuemevo payloads and GHL references keep working.
--  * A business is linked to its Supabase Auth login by businesses.auth_user_id;
--    the business id itself never changes.
--  * Money is numeric(14,2) (KES; credit-note allocation rounds to cents).
--  * The backend connects as a privileged role and bypasses RLS. RLS policies
--    only govern the dashboard (anon/authenticated keys), mirroring
--    firestore.rules: a business reads its own data and edits a short list of
--    settings; everything else is backend-only.

create extension if not exists pgcrypto;

-- updated_at maintenance -----------------------------------------------------
create or replace function public.set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- ============================================================================
-- Businesses (Firestore: users/{uid})
-- ============================================================================
create table public.businesses (
  id                          text primary key,              -- Firebase UID, kept forever
  auth_user_id                uuid unique references auth.users(id) on delete set null,
  display_name                text,
  name                        text check (char_length(name) <= 200),
  email                       text check (char_length(email) <= 320),
  phone                       text,
  address                     text,
  reply_to_email              text check (char_length(reply_to_email) <= 320),
  email_from_name             text,
  kra_pin                     text,
  country                     text,
  state                       text,
  city                        text,
  zip                         text,
  website                     text check (char_length(website) <= 500),
  logo_url                    text check (char_length(logo_url) <= 2000),
  invoice_layout              text,
  ghl_location_id             text,
  allow_partial_payments      boolean,
  minimum_partial_payment     numeric(14,2) check (minimum_partial_payment >= 0),
  card_payments_enabled       boolean,
  is_active                   boolean,                       -- null = onboarding not finished
  -- M-Pesa (not secret; the passkey lives encrypted in business_secrets)
  shortcode                   text check (char_length(shortcode) <= 20),
  account_type                text check (account_type in ('paybill', 'till')),
  account_number              text check (char_length(account_number) <= 40),
  store_number                text,
  mpesa_passkey_set           boolean not null default false,
  mpesa_updated_at            timestamptz,
  -- Stripe Connect
  stripe_account_id           text,
  stripe_onboarding_complete  boolean not null default false,
  -- Reminder rules (validated by PUT /api/business/reminders)
  reminders                   jsonb not null default '[]'::jsonb
                              check (jsonb_typeof(reminders) = 'array' and jsonb_array_length(reminders) <= 20),
  created_at                  timestamptz not null default now(),
  updated_at                  timestamptz not null default now()
);
create index businesses_shortcode_idx on public.businesses (shortcode);
create index businesses_ghl_location_idx on public.businesses (ghl_location_id);
create index businesses_active_idx on public.businesses (is_active);
create trigger businesses_updated_at before update on public.businesses
  for each row execute function public.set_updated_at();

-- Encrypted Daraja passkey (lib/secretBox). Never readable by clients.
create table public.business_secrets (
  business_id  text primary key references public.businesses(id) on delete cascade,
  passkey_enc  text not null,
  updated_at   timestamptz not null default now()
);

-- Per-business sequence numbers (BH-YYYY-NNNN, CN-YYYY-NNNN).
create table public.invoice_counters (
  business_id        text primary key references public.businesses(id) on delete cascade,
  invoice_count      integer not null default 0,
  credit_note_count  integer not null default 0
);

-- Atomically takes the next invoice / credit-note sequence number.
create or replace function public.next_counter(p_business_id text, p_kind text)
returns integer language plpgsql as $$
declare n integer;
begin
  insert into public.invoice_counters (business_id) values (p_business_id)
    on conflict (business_id) do nothing;
  if p_kind = 'invoice' then
    update public.invoice_counters set invoice_count = invoice_count + 1
      where business_id = p_business_id returning invoice_count into n;
  elsif p_kind = 'credit_note' then
    update public.invoice_counters set credit_note_count = credit_note_count + 1
      where business_id = p_business_id returning credit_note_count into n;
  else
    raise exception 'unknown counter kind %', p_kind;
  end if;
  return n;
end $$;

-- ============================================================================
-- Customers (derived from invoices; users/{uid}/customers)
-- ============================================================================
create table public.customers (
  business_id           text not null references public.businesses(id) on delete cascade,
  id                    text not null,                       -- sha256(business|email-or-phone)[0:24]
  name                  text,
  email                 text,
  phone                 text,
  invoice_count         integer not null default 0,
  open_count            integer not null default 0,
  overdue_count         integer not null default 0,
  total_invoiced        numeric(14,2) not null default 0,
  total_paid            numeric(14,2) not null default 0,
  outstanding           numeric(14,2) not null default 0,
  last_payment_at       timestamptz,
  last_invoice_at       timestamptz,
  email_opt_out         boolean not null default false,
  email_opt_out_at      timestamptz,
  email_opt_out_source  text,
  sms_opt_out           boolean not null default false,
  sms_opt_out_at        timestamptz,
  sms_opt_out_source    text,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  primary key (business_id, id)
);
create trigger customers_updated_at before update on public.customers
  for each row execute function public.set_updated_at();

-- ============================================================================
-- Invoices
-- ============================================================================
create table public.invoices (
  id                      text primary key default encode(gen_random_bytes(10), 'hex'),
  invoice_number          text not null,
  business_id             text not null references public.businesses(id) on delete restrict,
  customer_id             text,
  status                  text not null default 'sent'
                          check (status in ('sent', 'partial', 'paid', 'cancelled', 'void')),
  invoice_type            text not null default 'term_fee',
  source                  text,                              -- dashboard | csv | recurring | null (API)
  acuemevo_ref            text,
  -- Customer
  parent_name             text,
  parent_email            text,
  parent_phone            text,
  students                jsonb not null default '[]'::jsonb,
  line_items              jsonb not null default '[]'::jsonb,
  -- Money
  currency                text not null default 'KES',
  total_amount            numeric(14,2) not null default 0,
  amount_due              numeric(14,2) not null default 0 check (amount_due >= 0),
  amount_paid             numeric(14,2) not null default 0 check (amount_paid >= 0),
  discount_applied        numeric(14,2) not null default 0,
  credited_amount         numeric(14,2) not null default 0,  -- credit notes issued against it
  credit_applied          numeric(14,2) not null default 0,  -- family credit used to pay it
  credit_carried          numeric(14,2) not null default 0,  -- excess carried to family credit
  refunded_amount         numeric(14,2) not null default 0,
  -- Payment rules
  partial_payment_allowed boolean not null default false,
  minimum_payment         numeric(14,2),
  -- Meta
  reference               text,
  issue_date              date,
  due_date                date,
  import_id               text,
  recurring_id            text,
  recurring_run_date      date,
  related_invoice_id      text references public.invoices(id) on delete set null,  -- debit note -> original
  related_invoice_number  text,
  receipt_number          text,                              -- latest payment's receipt
  delivery                jsonb not null default '{}'::jsonb, -- { email: {status, at, error}, sms: {...} }
  -- QuickBooks
  qb_invoice_id           text,
  qb_payment_id           text,
  qb_synced_at            timestamptz,
  -- Lifecycle
  cancel_reason           text,
  cancelled_at            timestamptz,
  paid_at                 timestamptz,
  last_payment_at         timestamptz,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  unique (business_id, invoice_number),
  foreign key (business_id, customer_id) references public.customers(business_id, id)
    deferrable initially deferred
);
create index invoices_business_created_idx on public.invoices (business_id, created_at desc);
create index invoices_business_customer_idx on public.invoices (business_id, customer_id);
create index invoices_business_status_idx on public.invoices (business_id, status);
create index invoices_updated_idx on public.invoices (updated_at);
create index invoices_related_idx on public.invoices (related_invoice_id);
create trigger invoices_updated_at before update on public.invoices
  for each row execute function public.set_updated_at();

-- Append-only payment ledger (invoices/{id}/payments). The (invoice_id, id)
-- key is the idempotency key: stk_<CheckoutRequestID>, pesapal_<trackingId>,
-- or a receipt number — one payment can never be counted twice.
create table public.invoice_payments (
  invoice_id         text not null references public.invoices(id) on delete cascade,
  id                 text not null,
  receipt_number     text,
  amount             numeric(14,2) not null,
  method             text,
  amount_paid_after  numeric(14,2),
  status_after       text,
  qb_payment_id      text,
  qb_synced_at       timestamptz,
  created_at         timestamptz not null default now(),
  primary key (invoice_id, id)
);
create index invoice_payments_receipt_idx on public.invoice_payments (receipt_number);

-- Reminder send log (invoices/{id}/reminders); id = per-rule/channel/day key.
create table public.invoice_reminders (
  invoice_id   text not null references public.invoices(id) on delete cascade,
  id           text not null,
  business_id  text not null references public.businesses(id) on delete cascade,
  channel      text not null check (channel in ('email', 'sms')),
  rule_id      text,
  rule_name    text,
  trigger      text,                                         -- schedule | manual
  day          date,
  status       text not null check (status in ('sending', 'sent', 'skipped', 'failed')),
  attempts     integer not null default 0,
  lease_until  timestamptz,
  reason       text,
  error        text,
  details      jsonb,                                        -- provider ids etc.
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  primary key (invoice_id, id)
);
create trigger invoice_reminders_updated_at before update on public.invoice_reminders
  for each row execute function public.set_updated_at();

-- ============================================================================
-- Credit notes and family credit
-- ============================================================================
create table public.credit_notes (
  id                    text primary key default encode(gen_random_bytes(10), 'hex'),
  business_id           text not null references public.businesses(id) on delete restrict,
  invoice_id            text not null references public.invoices(id) on delete restrict,
  invoice_number        text,
  credit_note_number    text not null,
  amount                numeric(14,2) not null check (amount > 0),
  applied               numeric(14,2) not null default 0,
  excess                numeric(14,2) not null default 0,
  excess_treatment      text check (excess_treatment in ('credit', 'refund')),
  reason                text,
  parent_name           text,
  parent_email          text,
  currency              text not null default 'KES',
  line_items            jsonb not null default '[]'::jsonb,
  cancels_invoice       boolean not null default false,
  created_by            text,
  qb_credit_memo_id     text,
  qb_application_id     text,
  qb_refund_receipt_id  text,
  created_at            timestamptz not null default now(),
  unique (business_id, credit_note_number)
);
create index credit_notes_invoice_idx on public.credit_notes (invoice_id);

-- A parent's carried-over credit, per business + email.
create table public.family_credits (
  id            text primary key,                            -- <businessId>_<sha1(email)[0:24]>
  business_id   text not null references public.businesses(id) on delete cascade,
  parent_email  text not null,
  parent_name   text,
  balance       numeric(14,2) not null default 0 check (balance >= 0),
  updated_at    timestamptz not null default now(),
  unique (business_id, parent_email)
);
create trigger family_credits_updated_at before update on public.family_credits
  for each row execute function public.set_updated_at();

-- Where each family credit came from and how much is left of it.
create table public.family_credit_entries (
  family_credit_id    text not null references public.family_credits(id) on delete cascade,
  credit_note_id      text not null references public.credit_notes(id) on delete restrict,
  credit_note_number  text,
  amount              numeric(14,2) not null,
  remaining           numeric(14,2) not null check (remaining >= 0),
  position            integer not null,                      -- FIFO order
  primary key (family_credit_id, credit_note_id)
);

-- Family credit consumed by an invoice (invoices.creditsApplied).
create table public.invoice_credit_applications (
  id                  bigint generated always as identity primary key,
  invoice_id          text not null references public.invoices(id) on delete cascade,
  credit_note_id      text not null references public.credit_notes(id) on delete restrict,
  credit_note_number  text,
  amount              numeric(14,2) not null check (amount > 0),
  qb_payment_id       text,
  created_at          timestamptz not null default now()
);
create index invoice_credit_applications_invoice_idx on public.invoice_credit_applications (invoice_id);

-- ============================================================================
-- Payments received (users/{uid}/transactions): STK push, C2B, Pesapal
-- ============================================================================
create table public.transactions (
  id                    text primary key,                    -- CheckoutRequestID | C2B TransID | provider id
  business_id           text not null references public.businesses(id) on delete restrict,
  source                text not null,                       -- stk_push | c2b | pesapal | ...
  status                text not null
                        check (status in ('pending', 'success', 'failed', 'timed_out', 'duplicate')),
  amount                numeric(14,2) not null,              -- requested
  paid_amount           numeric(14,2),                       -- confirmed
  currency              text not null default 'KES',
  phone                 text,                                -- masked, last 4 only
  phone_enc             text,                                -- encrypted full number (retries)
  receipt_number        text,
  merchant_request_id   text,
  account_ref           text,
  invoice_id            text references public.invoices(id) on delete set null,
  customer_email        text,
  customer_name         text,
  -- GoHighLevel
  ghl_location_id       text,
  ghl_invoice_id        text,
  ghl_contact_id        text,
  ghl_contact_synced_at timestamptz,
  -- Retries (a new STK attempt for a failed one)
  retry_of              text,
  root_checkout_id      text,
  attempt               integer not null default 1,
  retried_by            text,
  retry_count           integer not null default 0,
  last_retry_at         timestamptz,
  latest_retry_id       text,
  -- Status polling / reconciler
  query_attempts        integer not null default 0,
  last_queried_at       timestamptz,
  lease_until           timestamptz,
  -- Outcome
  result_code           integer,
  result_desc           text,
  failure_reason        text,
  failure_label         text,
  failed_by             text,
  failed_at             timestamptz,
  confirmed_by          text,
  duplicate_of          text references public.transactions(id) on delete set null,
  -- Refunds (recorded; BiloPay never moves the money)
  refunded_amount       numeric(14,2) not null default 0,
  refund_status         text check (refund_status in ('partial', 'full')),
  -- QuickBooks
  qb_payment_id         text,
  qb_synced_at          timestamptz,
  -- Provider-specific extras (C2B: transactionType, transactionTime, billRefNumber,
  -- orgAccountBalance, thirdPartyTransID, first/middle/last name, shortCode ...)
  provider_data         jsonb not null default '{}'::jsonb,
  completed_at          timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
create index transactions_business_created_idx on public.transactions (business_id, created_at desc);
create index transactions_status_created_idx on public.transactions (status, created_at);
create index transactions_status_completed_idx on public.transactions (status, completed_at);
create index transactions_invoice_idx on public.transactions (invoice_id);
create index transactions_receipt_idx on public.transactions (receipt_number);
create trigger transactions_updated_at before update on public.transactions
  for each row execute function public.set_updated_at();

-- Each M-Pesa receipt counts once across STK and C2B.
create table public.mpesa_receipts (
  receipt_number  text primary key,
  business_id     text references public.businesses(id) on delete set null,
  transaction_id  text not null references public.transactions(id) on delete cascade,
  source          text not null check (source in ('stk', 'c2b')),
  created_at      timestamptz not null default now()
);

-- Refund records (users/{uid}/refunds).
create table public.refunds (
  id              text primary key,                          -- rf_<sha256(business|idempotencyKey)>
  business_id     text not null references public.businesses(id) on delete restrict,
  payment_id      text not null references public.transactions(id) on delete restrict,
  invoice_id      text references public.invoices(id) on delete set null,
  receipt_number  text,
  invoice_number  text,
  payment_amount  numeric(14,2),
  amount          numeric(14,2) not null check (amount > 0),
  reason          text not null check (reason in ('duplicate', 'overpaid', 'cancelled_service', 'customer_request', 'other')),
  note            text,
  status          text not null check (status in ('pending', 'completed', 'cancelled')),
  method          text not null default 'manual',
  source          text,
  created_by      text,
  completed_at    timestamptz,
  cancelled_at    timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index refunds_business_created_idx on public.refunds (business_id, created_at desc);
create index refunds_payment_idx on public.refunds (payment_id);
create trigger refunds_updated_at before update on public.refunds
  for each row execute function public.set_updated_at();

-- Card payments via Stripe Connect.
create table public.stripe_transactions (
  id                 text primary key,                       -- PaymentIntent id
  business_id        text references public.businesses(id) on delete set null,
  amount             numeric(14,2) not null,
  currency           text not null,
  status             text not null,
  stripe_account_id  text,
  ghl_location_id    text,
  ghl_contact_id     text,
  customer_phone     text,
  customer_email     text,
  description        text,
  completed_at       timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create trigger stripe_transactions_updated_at before update on public.stripe_transactions
  for each row execute function public.set_updated_at();

-- ============================================================================
-- Recurring invoices and CSV imports
-- ============================================================================
create table public.recurring_schedules (
  id               text primary key default encode(gen_random_bytes(10), 'hex'),
  business_id      text not null references public.businesses(id) on delete cascade,
  name             text not null,
  template         jsonb not null,                           -- validated invoice draft
  interval_unit    text not null check (interval_unit in ('day', 'week', 'month')),
  interval_every   integer not null check (interval_every >= 1),
  start_date       date not null,
  end_date         date,
  due_in_days      integer not null default 7 check (due_in_days between 0 and 90),
  send_email       boolean not null default true,
  send_sms         boolean not null default false,
  active           boolean not null default true,
  status           text not null default 'active',
  run_count        integer not null default 0,
  next_run_date    date,
  last_run_date    date,
  last_invoice_id  text references public.invoices(id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index recurring_due_idx on public.recurring_schedules (active, next_run_date);
create index recurring_business_idx on public.recurring_schedules (business_id);
create trigger recurring_schedules_updated_at before update on public.recurring_schedules
  for each row execute function public.set_updated_at();
alter table public.invoices
  add constraint invoices_recurring_fk foreign key (recurring_id)
  references public.recurring_schedules(id) on delete set null;

create table public.imports (
  id           text primary key,
  business_id  text not null references public.businesses(id) on delete cascade,
  fingerprint  text,
  status       text not null check (status in ('running', 'done', 'failed')),
  rows         integer,
  valid        integer,
  invalid      integer,
  created      integer not null default 0,
  created_by   text,
  created_at   timestamptz not null default now(),
  finished_at  timestamptz
);
create index imports_business_idx on public.imports (business_id, created_at desc);

-- ============================================================================
-- Audit and security
-- ============================================================================
-- users/{uid}/audit and the old global mpesa_audit_log, in one table.
create table public.audit_log (
  id           bigint generated always as identity primary key,
  business_id  text references public.businesses(id) on delete cascade,
  event        text not null,
  actor        jsonb,
  target       jsonb,
  meta         jsonb,
  details      jsonb,        -- payment-event fields (checkoutRequestId, amount, masked phone, ...)
  success      boolean,
  ip_hash      text,
  created_at   timestamptz not null default now()
);
create index audit_log_business_created_idx on public.audit_log (business_id, created_at desc);

create table public.security_events (
  id               bigint generated always as identity primary key,
  type             text not null,
  scope            text,
  route            text,
  business_id      text,
  phone_masked     text,
  ip_hash          text,
  retry_after_sec  integer,
  created_at       timestamptz not null default now()
);

-- STK push sliding-window counters (keyed hashes only, never raw phone/IP).
create table public.rate_limits (
  id          text primary key,                              -- <scope>_<hash>
  scope       text not null,
  hits        bigint[] not null default '{}',                -- epoch ms
  expire_at   timestamptz not null,
  updated_at  timestamptz not null default now()
);
create index rate_limits_expire_idx on public.rate_limits (expire_at);

-- ============================================================================
-- Integrations
-- ============================================================================
create table public.integrations (
  business_id                  text primary key references public.businesses(id) on delete cascade,
  acuemevo_key_hash            text unique,
  acuemevo_key_last4           text,
  acuemevo_key_created_at      timestamptz,
  acuemevo_callback_url        text,
  acuemevo_callback_updated_at timestamptz,
  acuemevo_signing_secret      text,
  acuemevo_signing_rotated_at  timestamptz,
  acuemevo_last_delivery       jsonb,
  updated_at                   timestamptz not null default now()
);
create trigger integrations_updated_at before update on public.integrations
  for each row execute function public.set_updated_at();

-- API key lookup by hash (Firestore: integration_keys/{hash}).
create table public.integration_keys (
  key_hash     text primary key,
  business_id  text not null references public.businesses(id) on delete cascade,
  provider     text not null,
  created_at   timestamptz not null default now()
);

-- School-system notifications, committed with the payment (transactional outbox).
create table public.webhook_outbox (
  id               text primary key,                         -- inv_<invoiceId>_<ledgerId>
  provider         text not null default 'acuemevo',
  business_id      text references public.businesses(id) on delete cascade,
  event            text not null,
  payload          jsonb not null,
  status           text not null check (status in ('pending', 'delivered', 'failed', 'skipped')),
  attempts         integer not null default 0,
  next_attempt_at  timestamptz not null default now(),
  leased_until     timestamptz,
  last_status      integer,
  last_error       text,
  delivered_at     timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index webhook_outbox_due_idx on public.webhook_outbox (status, next_attempt_at);
create index webhook_outbox_business_idx on public.webhook_outbox (business_id, status);
create trigger webhook_outbox_updated_at before update on public.webhook_outbox
  for each row execute function public.set_updated_at();

create table public.quickbooks_tokens (
  business_id    text primary key references public.businesses(id) on delete cascade,
  realm_id       text not null,
  access_token   text not null,
  refresh_token  text not null,
  expires_at     timestamptz not null,
  environment    text,
  updated_at     timestamptz not null default now()
);

create table public.qb_sync_queue (
  id               text primary key,                         -- payment_<receipt> | invoice_<id> | ...
  op               text not null,
  args             jsonb not null,
  business_id      text references public.businesses(id) on delete cascade,
  status           text not null check (status in ('pending', 'done', 'failed')),
  attempts         integer not null default 0,
  last_error       text,
  next_attempt_at  timestamptz not null default now(),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index qb_sync_queue_status_idx on public.qb_sync_queue (status, next_attempt_at);
create trigger qb_sync_queue_updated_at before update on public.qb_sync_queue
  for each row execute function public.set_updated_at();

create table public.ghl_oauth_tokens (
  location_id    text primary key,
  company_id     text,
  access_token   text not null,
  refresh_token  text not null,
  expires_at     timestamptz not null,
  scope          text,
  user_type      text,
  updated_at     timestamptz not null default now()
);

-- ============================================================================
-- SMS
-- ============================================================================
create table public.sms_usage (
  business_id  text not null references public.businesses(id) on delete cascade,
  month        text not null check (month ~ '^\d{4}-\d{2}$'),
  count        integer not null default 0,
  updated_at   timestamptz not null default now(),
  primary key (business_id, month)
);

-- Account-wide SMS opt-out, keyed by a hash of the number.
create table public.sms_optouts (
  phone_hash  text primary key,
  source      text,
  sender_id   text,
  created_at  timestamptz not null default now()
);

-- Nightly reconciliation report, one per Nairobi day.
create table public.reconciliation_reports (
  date      date primary key,
  report    jsonb not null,
  ok        boolean not null,
  saved_at  timestamptz not null default now()
);

-- ============================================================================
-- Row Level Security (dashboard access; mirrors firestore.rules)
-- ============================================================================
-- Every table: RLS on, no policy = no client access. The backend's role bypasses RLS.
do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

-- The business id of the signed-in dashboard user.
create or replace function public.my_business_id() returns text
language sql stable security definer set search_path = public as $$
  select id from public.businesses where auth_user_id = auth.uid()
$$;
revoke all on function public.my_business_id() from public;
grant execute on function public.my_business_id() to authenticated;

-- Owner can read their own rows.
create policy "owner reads business"     on public.businesses          for select to authenticated using (auth_user_id = auth.uid());
create policy "owner reads customers"    on public.customers           for select to authenticated using (business_id = public.my_business_id());
create policy "owner reads invoices"     on public.invoices            for select to authenticated using (business_id = public.my_business_id());
create policy "owner reads payments"     on public.invoice_payments    for select to authenticated
  using (exists (select 1 from public.invoices i where i.id = invoice_id and i.business_id = public.my_business_id()));
create policy "owner reads reminders"    on public.invoice_reminders   for select to authenticated using (business_id = public.my_business_id());
create policy "owner reads transactions" on public.transactions        for select to authenticated using (business_id = public.my_business_id());
create policy "owner reads refunds"      on public.refunds             for select to authenticated using (business_id = public.my_business_id());
create policy "owner reads recurring"    on public.recurring_schedules for select to authenticated using (business_id = public.my_business_id());
create policy "owner reads imports"      on public.imports             for select to authenticated using (business_id = public.my_business_id());
create policy "owner reads audit"        on public.audit_log           for select to authenticated using (business_id = public.my_business_id());

-- Settings a business may edit itself (firestore.rules editableKeys). M-Pesa
-- credentials and reminder rules go through the backend (encrypted / validated
-- / audited), so their columns are not granted.
revoke update on public.businesses from authenticated, anon;
grant update (display_name, name, address, phone, email, reply_to_email, email_from_name,
              kra_pin, country, state, city, zip, website, logo_url, invoice_layout,
              ghl_location_id, allow_partial_payments, minimum_partial_payment,
              card_payments_enabled, is_active, updated_at)
  on public.businesses to authenticated;
create policy "owner edits settings" on public.businesses for update to authenticated
  using (auth_user_id = auth.uid()) with check (auth_user_id = auth.uid());

-- is_active may be set by the business once (finishing onboarding, null -> true);
-- after that only BiloPay (backend) can change it, so a suspended business
-- can't re-activate itself.
create or replace function public.guard_business_is_active() returns trigger
language plpgsql as $$
begin
  if new.is_active is distinct from old.is_active
     and current_user in ('authenticated', 'anon')
     and not (old.is_active is null and new.is_active = true) then
    raise exception 'is_active can only be changed by BiloPay' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger businesses_guard_is_active before update on public.businesses
  for each row execute function public.guard_business_is_active();

-- Realtime: the dashboard listens to these (replaces Firestore onSnapshot).
alter publication supabase_realtime add table
  public.invoices, public.transactions, public.customers, public.recurring_schedules;
