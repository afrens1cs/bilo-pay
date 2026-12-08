-- BiloPay phase 3: Supabase Auth, dashboard reads, Realtime and logo storage
-- (replaces Firebase Auth, the remaining Firestore client reads and
-- Firebase Storage / storage.rules).

-- ============================================================================
-- New sign-in user -> business row
-- ============================================================================
-- A dashboard signup gets a new business whose id is the auth user's id.
-- Users imported from Firebase (scripts/firebase-users-to-supabase.js) carry
-- app_metadata.business_id = their Firebase UID and are linked to that existing
-- business instead. app_metadata can only be set with the service role, so a
-- client signup can never claim someone else's business.
create or replace function public.handle_new_auth_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  bid text := coalesce(nullif(new.raw_app_meta_data->>'business_id', ''), new.id::text);
begin
  update public.businesses set auth_user_id = new.id where id = bid and auth_user_id is null;
  if not found then
    insert into public.businesses (id, auth_user_id, display_name, email)
    values (bid, new.id, nullif(new.raw_user_meta_data->>'display_name', ''), new.email)
    on conflict (id) do nothing;
  end if;
  return new;
end $$;
revoke all on function public.handle_new_auth_user() from public, anon, authenticated;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_auth_user();

-- ============================================================================
-- Dashboard reads for invoice adjustments (Firestore kept these as arrays on
-- the invoice; the dashboard rebuilds them from these tables)
-- ============================================================================
create policy "owner reads credit notes" on public.credit_notes for select to authenticated
  using (business_id = public.my_business_id());
create policy "owner reads credit applications" on public.invoice_credit_applications for select to authenticated
  using (exists (select 1 from public.invoices i where i.id = invoice_id and i.business_id = public.my_business_id()));

-- Per-invoice reminder log updates live on the dashboard.
alter publication supabase_realtime add table public.invoice_reminders;

-- ============================================================================
-- Business logos (was Firebase Storage logos/{uid}/...)
-- ============================================================================
-- Public read (shown on invoices, emails and the pay page); only the owning
-- business writes under <businessId>/; images under 10 MB.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('logos', 'logos', true, 10 * 1024 * 1024, array['image/*'])
on conflict (id) do update
  set public = excluded.public, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- Upserts (replacing the logo) need select + insert + update.
create policy "owner reads own logos" on storage.objects for select to authenticated
  using (bucket_id = 'logos' and (storage.foldername(name))[1] = public.my_business_id());
create policy "owner uploads logos" on storage.objects for insert to authenticated
  with check (bucket_id = 'logos' and (storage.foldername(name))[1] = public.my_business_id());
create policy "owner replaces logos" on storage.objects for update to authenticated
  using (bucket_id = 'logos' and (storage.foldername(name))[1] = public.my_business_id())
  with check (bucket_id = 'logos' and (storage.foldername(name))[1] = public.my_business_id());
create policy "owner deletes logos" on storage.objects for delete to authenticated
  using (bucket_id = 'logos' and (storage.foldername(name))[1] = public.my_business_id());
