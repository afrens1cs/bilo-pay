-- Archiving failed payment attempts (dashboard clean-up).
--
-- A merchant can archive a failed or timed-out attempt to take it off the
-- active dashboard (Recent transactions, Needs attention). Archiving is a
-- flag, never a delete: the row keeps its status, M-Pesa identifiers, result
-- code/description, failure reason and receipt, and Reports still count it.
--
-- A row is hidden only while it is archived AND still failed/timed out
-- (lib/txArchive.js). If M-Pesa later confirms the payment (late callback or
-- status query), the payment paths change only the status columns, so the
-- row counts and shows as paid again while archived_at keeps the history.
-- Every archive and restore is also written to audit_log.
--
-- Writes go through the backend only (PATCH /api/payments/:id/archive and
-- /restore, checked against the signed-in business); the dashboard's RLS
-- policy on transactions stays read-only.
--
-- Additive and safe to re-run.

alter table public.transactions add column if not exists archived_at    timestamptz;
alter table public.transactions add column if not exists archived_by    text;   -- auth user id / email of who archived it
alter table public.transactions add column if not exists archive_reason text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'transactions_archive_reason_len') then
    alter table public.transactions
      add constraint transactions_archive_reason_len check (archive_reason is null or char_length(archive_reason) <= 200);
  end if;
end $$;

-- The Archived view: one business's archived rows, newest archive first.
create index if not exists transactions_business_archived_idx
  on public.transactions (business_id, archived_at desc)
  where archived_at is not null;
