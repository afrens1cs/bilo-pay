-- Durable store for Safaricom STK Push result callbacks.
--
-- A callback is written here (in its own committed statement) BEFORE Safaricom
-- gets "Accepted"; processing happens afterwards and is retried from this row
-- until it succeeds, so a crash, a database blip or a bug while recording the
-- payment never loses the result. Safaricom does not resend callbacks, and in
-- sandbox the STK status query often answers 404.001.01, so this row may be
-- the only copy of the result there is.
--
-- A stored callback is evidence, not a payment: the transaction only changes
-- once processing has matched it to our own STK attempt (CheckoutRequestID AND
-- MerchantRequestID, amount) through the idempotent paths in
-- services/mpesaPayments.js.
--
-- Additive and safe to re-run.

create table if not exists public.mpesa_callback_events (
  id                   bigint generated always as identity primary key,
  kind                 text not null default 'stk' check (kind in ('stk')),
  -- Parsed identity (null on a rejected, unparseable callback)
  checkout_request_id  text,
  merchant_request_id  text,
  result_code          integer,
  -- The callback as received, with PhoneNumber removed (it is kept encrypted
  -- in phone_enc, like transactions.phone_enc).
  payload              jsonb not null,
  payload_sha256       text not null,
  phone_enc            text,
  source_ip            text,
  -- received -> processing -> processed | failed (retried) | dead (gave up)
  -- quarantined: authenticated but does not match our STK attempt (never applied)
  -- rejected:    authenticated but malformed (answered 400, never applied)
  status               text not null default 'received'
                       check (status in ('received', 'processing', 'processed', 'failed', 'dead', 'quarantined', 'rejected')),
  outcome              text,        -- recorded_success | already_recorded | recorded_failure | no_change
  status_reason        text,        -- why quarantined / rejected
  transaction_id       text references public.transactions(id) on delete set null,
  business_id          text references public.businesses(id) on delete set null,
  attempts             integer not null default 0,
  last_error           text,
  next_attempt_at      timestamptz not null default now(),
  locked_until         timestamptz,
  received_at          timestamptz not null default now(),
  processed_at         timestamptz,
  updated_at           timestamptz not null default now()
);

-- The same delivery twice (byte-for-byte after normalisation) is one event.
create unique index if not exists mpesa_callback_events_payload_uidx
  on public.mpesa_callback_events (payload_sha256);
create index if not exists mpesa_callback_events_checkout_idx
  on public.mpesa_callback_events (checkout_request_id);
create index if not exists mpesa_callback_events_due_idx
  on public.mpesa_callback_events (next_attempt_at)
  where status in ('received', 'failed', 'processing');

drop trigger if exists mpesa_callback_events_updated_at on public.mpesa_callback_events;
create trigger mpesa_callback_events_updated_at before update on public.mpesa_callback_events
  for each row execute function public.set_updated_at();

-- Backend only: RLS on with no policies, so the dashboard keys can't read it.
alter table public.mpesa_callback_events enable row level security;
revoke all on public.mpesa_callback_events from anon, authenticated;
