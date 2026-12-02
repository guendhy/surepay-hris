-- =============================================================================
-- Surepay HRIS — 0017 Bank account and government ID numbers without app
-- encryption, readable only by HR, Accounting, the President / CEO and
-- Super Admin
--
-- No FIELD_ENCRYPTION_KEY is needed any more. Full numbers live in two
-- restricted tables that only holders of employee.view_numbers can read, in an
-- MFA-verified session:
--   HR Manager, HR Staff, Accounting, President / CEO, Super Admin.
-- Everyone else sees the last 4 digits (unchanged columns *_last4).
-- Numbers are written only through the functions below (which check the
-- existing manage permissions) and have no audit trigger, so they are never
-- copied into audit_log.
-- =============================================================================

insert into public.permissions (code, module, description) values
  ('employee.view_numbers', 'employees', 'View full bank account and government ID numbers (MFA required)')
on conflict (code) do nothing;

insert into public.role_permissions (role_id, permission_code)
select r.id, 'employee.view_numbers' from public.roles r
where r.code in ('hr_manager', 'hr_staff', 'accounting', 'ceo', 'super_admin')
on conflict do nothing;

create table public.employee_bank_accounts (
  employee_id uuid primary key references public.employees (id) on delete cascade,
  bank_name text,
  account_number text not null check (account_number ~ '^[0-9A-Za-z]{4,34}$'),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null
);

create table public.employee_government_id_numbers (
  employee_id uuid primary key references public.employees (id) on delete cascade,
  tin text check (tin is null or tin ~ '^[0-9]{9,15}$'),
  sss text check (sss is null or sss ~ '^[0-9]{10,12}$'),
  philhealth text check (philhealth is null or philhealth ~ '^[0-9]{12,14}$'),
  pagibig text check (pagibig is null or pagibig ~ '^[0-9]{12,14}$'),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null
);

alter table public.employee_bank_accounts enable row level security;
alter table public.employee_government_id_numbers enable row level security;

create policy bank_accounts_select on public.employee_bank_accounts for select to authenticated
  using (private.has_sensitive_permission('employee.view_numbers'));
create policy gov_id_numbers_select on public.employee_government_id_numbers for select to authenticated
  using (private.has_sensitive_permission('employee.view_numbers'));

revoke all on public.employee_bank_accounts from anon;
revoke all on public.employee_government_id_numbers from anon;

-- Payroll bank account (HR Manager / Payroll: employee.manage_compensation).
create or replace function public.set_employee_bank_account(p_employee_id uuid, p_bank_name text, p_account_number text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_account text := regexp_replace(coalesce(p_account_number, ''), '[[:space:]-]', '', 'g');
begin
  if not private.has_sensitive_permission('employee.manage_compensation') then
    raise exception 'You are not allowed to change bank details (MFA session required).';
  end if;
  if v_account !~ '^[0-9A-Za-z]{4,34}$' then
    raise exception 'Enter a valid account number.';
  end if;
  insert into public.employee_bank_accounts as b (employee_id, bank_name, account_number, updated_by)
  values (p_employee_id, nullif(trim(p_bank_name), ''), v_account, auth.uid())
  on conflict (employee_id) do update
    set bank_name = excluded.bank_name, account_number = excluded.account_number,
        updated_at = now(), updated_by = excluded.updated_by;
  update public.employee_compensation
  set bank_account_last4 = right(v_account, 4), bank_account_enc = null,
      bank_name = coalesce(nullif(trim(p_bank_name), ''), bank_name)
  where employee_id = p_employee_id;
  perform public.log_event('admin.bank_account_updated', jsonb_build_object('employee_id', p_employee_id));
end;
$$;

-- Government IDs (HR: employee.manage_sensitive). Null keeps the stored value.
create or replace function public.set_government_id_numbers(
  p_employee_id uuid, p_tin text, p_sss text, p_philhealth text, p_pagibig text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tin text := nullif(regexp_replace(coalesce(p_tin, ''), '[^0-9]', '', 'g'), '');
  v_sss text := nullif(regexp_replace(coalesce(p_sss, ''), '[^0-9]', '', 'g'), '');
  v_ph text := nullif(regexp_replace(coalesce(p_philhealth, ''), '[^0-9]', '', 'g'), '');
  v_pi text := nullif(regexp_replace(coalesce(p_pagibig, ''), '[^0-9]', '', 'g'), '');
begin
  if not private.has_sensitive_permission('employee.manage_sensitive') then
    raise exception 'You are not allowed to change government IDs (MFA session required).';
  end if;
  if v_tin is null and v_sss is null and v_ph is null and v_pi is null then
    raise exception 'Enter at least one ID to update.';
  end if;

  insert into public.employee_government_id_numbers as g (employee_id, tin, sss, philhealth, pagibig, updated_by)
  values (p_employee_id, v_tin, v_sss, v_ph, v_pi, auth.uid())
  on conflict (employee_id) do update set
    tin = coalesce(excluded.tin, g.tin),
    sss = coalesce(excluded.sss, g.sss),
    philhealth = coalesce(excluded.philhealth, g.philhealth),
    pagibig = coalesce(excluded.pagibig, g.pagibig),
    updated_at = now(), updated_by = excluded.updated_by;

  insert into public.employee_government_ids as m (employee_id, tin_last4, sss_last4, philhealth_last4, pagibig_last4, updated_by)
  values (p_employee_id, right(v_tin, 4), right(v_sss, 4), right(v_ph, 4), right(v_pi, 4), auth.uid())
  on conflict (employee_id) do update set
    tin_last4 = coalesce(excluded.tin_last4, m.tin_last4), tin_enc = case when excluded.tin_last4 is null then m.tin_enc end,
    sss_last4 = coalesce(excluded.sss_last4, m.sss_last4), sss_enc = case when excluded.sss_last4 is null then m.sss_enc end,
    philhealth_last4 = coalesce(excluded.philhealth_last4, m.philhealth_last4), philhealth_enc = case when excluded.philhealth_last4 is null then m.philhealth_enc end,
    pagibig_last4 = coalesce(excluded.pagibig_last4, m.pagibig_last4), pagibig_enc = case when excluded.pagibig_last4 is null then m.pagibig_enc end,
    updated_at = now(), updated_by = excluded.updated_by;

  perform public.log_event('admin.government_ids_updated', jsonb_build_object('employee_id', p_employee_id));
end;
$$;

revoke execute on function public.set_employee_bank_account(uuid, text, text) from anon, public;
revoke execute on function public.set_government_id_numbers(uuid, text, text, text, text) from anon, public;
grant execute on function public.set_employee_bank_account(uuid, text, text) to authenticated;
grant execute on function public.set_government_id_numbers(uuid, text, text, text, text) to authenticated;
