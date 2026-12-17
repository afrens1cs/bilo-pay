-- Expenses and school terms, for the Overview's profitability analytics.
-- Additive: two new tables, nothing existing changes. Money is integer cents.
-- The dashboard may only READ its own rows (RLS); every write goes through
-- the backend, which scopes it to the signed-in business.

create table if not exists public.expenses (
  id            text primary key default encode(gen_random_bytes(10), 'hex'),
  business_id   text not null references public.businesses(id) on delete cascade,
  amount_cents  bigint not null check (amount_cents > 0 and amount_cents <= 100000000000),
  currency      text not null default 'KES' check (currency = 'KES'),
  category      text not null check (char_length(category) between 1 and 60),
  spent_on      date not null,                          -- the (first) date, Nairobi calendar day
  recurrence    text not null default 'none'
                check (recurrence in ('none', 'weekly', 'monthly', 'termly', 'yearly')),
  recurs_until  date,                                    -- last date a recurring expense applies (inclusive)
  note          text check (char_length(note) <= 500),
  import_id     text,                                    -- CSV import that created it (re-sends skip)
  import_row    integer,
  created_by    text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  deleted_at    timestamptz,                             -- soft delete: history stays auditable
  check (recurs_until is null or recurs_until >= spent_on),
  check (recurrence <> 'none' or recurs_until is null)
);

create index if not exists expenses_business_spent_idx
  on public.expenses (business_id, spent_on desc) where deleted_at is null;
create unique index if not exists expenses_import_row_uidx
  on public.expenses (business_id, import_id, import_row) where import_id is not null;

create table if not exists public.school_terms (
  id           text primary key default encode(gen_random_bytes(10), 'hex'),
  business_id  text not null references public.businesses(id) on delete cascade,
  name         text not null check (char_length(name) between 1 and 60),
  starts_on    date not null,
  ends_on      date not null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  check (ends_on >= starts_on),
  check (ends_on - starts_on <= 200)
);

create index if not exists school_terms_business_idx on public.school_terms (business_id, starts_on);

alter table public.expenses enable row level security;
alter table public.school_terms enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where tablename = 'expenses' and policyname = 'owner reads expenses') then
    create policy "owner reads expenses" on public.expenses for select to authenticated
      using (business_id = public.my_business_id());
  end if;
  if not exists (select 1 from pg_policies where tablename = 'school_terms' and policyname = 'owner reads terms') then
    create policy "owner reads terms" on public.school_terms for select to authenticated
      using (business_id = public.my_business_id());
  end if;
end $$;
