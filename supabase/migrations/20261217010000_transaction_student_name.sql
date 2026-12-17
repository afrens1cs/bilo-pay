-- The student a payment is for, so receipts and the dashboard can name them.
-- Invoice payments copy the invoice's student names; payments through the
-- general payment link store the name the payer typed. Additive and nullable:
-- older rows and non-school payments simply have none.
alter table public.transactions add column if not exists student_name text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'transactions_student_name_len') then
    alter table public.transactions
      add constraint transactions_student_name_len check (student_name is null or char_length(student_name) <= 200);
  end if;
end $$;
