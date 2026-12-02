-- =============================================================================
-- Surepay HRIS — 0013 Fund requests and DTR
--
-- Fund requests (form F-TVP-18A "Travel Fund Request" and a general fund request
-- for subscriptions, equipment, services …):
--   employee submits → President/CEO approves (or returns/rejects)
--   → Accounting releases (amount, method, reference) → requester confirms receipt.
--   Travel requests get a liquidation due date: 5 working days after return.
-- The payout bank account number is encrypted by the app (AES-256-GCM); the
-- database keeps ciphertext and the last 4 digits only.
--
-- DTR (Daily Time Record) per cut-off: employee (or HR) submits the summary and
-- the scanned/biometric DTR; HR verifies; Accounting and the CEO see every DTR
-- when releasing payroll funds.
-- =============================================================================

insert into public.permissions (code, module, description) values
  ('fund.approve',  'funds', 'Approve, return or reject fund requests (President / CEO, MFA required)'),
  ('fund.release',  'funds', 'Release approved fund requests (Accounting, MFA required)'),
  ('fund.view_all', 'funds', 'View every fund request'),
  ('dtr.view_all',  'dtr',   'View every employee''s DTR'),
  ('dtr.manage',    'dtr',   'Add DTRs for any employee and verify or return them')
on conflict (code) do nothing;

insert into public.roles (code, name, description, is_system, requires_mfa) values
  ('ceo',        'President / CEO', 'Approves fund requests; sees fund requests and DTRs.', true, true),
  ('accounting', 'Accounting',      'Releases approved funds; sees fund requests and DTRs.', true, true)
on conflict (code) do nothing;

insert into public.role_permissions (role_id, permission_code)
select r.id, p.code
from public.roles r
join lateral (values
  ('ceo',             array['fund.approve', 'fund.view_all', 'dtr.view_all']),
  ('accounting',      array['fund.release', 'fund.view_all', 'dtr.view_all']),
  ('hr_manager',      array['dtr.view_all', 'dtr.manage']),
  ('hr_staff',        array['dtr.view_all', 'dtr.manage']),
  ('payroll_officer', array['dtr.view_all']),
  ('auditor',         array['fund.view_all', 'dtr.view_all'])
) as m(role_code, perms) on m.role_code = r.code
cross join lateral unnest(m.perms) as perm(code)
join public.permissions p on p.code = perm.code
on conflict do nothing;

-- Active users holding a permission (for notifications).
create or replace function private.users_with_permission(p_code text)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select distinct ur.user_id
  from public.user_roles ur
  join public.role_permissions rp on rp.role_id = ur.role_id
  join public.profiles pr on pr.id = ur.user_id and pr.is_active
  where rp.permission_code = p_code;
$$;

-- Display name of the signed-in user (employee name, else profile name, else email).
create or replace function private.current_user_name()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select e.first_name || ' ' || e.last_name from public.employees e where e.user_id = auth.uid() limit 1),
    (select coalesce(nullif(p.full_name, ''), p.email) from public.profiles p where p.id = auth.uid())
  );
$$;

-- ---------------------------------------------------------------------------
-- Fund requests
-- ---------------------------------------------------------------------------
create type public.fund_request_status as enum
  ('pending', 'approved', 'returned', 'rejected', 'released', 'received', 'cancelled');

create table public.fund_requests (
  id uuid primary key default gen_random_uuid(),
  control_no text not null unique,
  request_type text not null check (request_type in ('travel', 'general')),
  employee_id uuid not null references public.employees (id) on delete restrict,
  purpose text not null check (length(trim(purpose)) between 3 and 1000),
  -- travel
  destination text check (destination is null or length(destination) <= 200),
  departure_date date,
  return_date date,
  mode_of_assignment text check (mode_of_assignment in ('verbal', 'viber')),
  -- general
  category text check (category in ('subscription', 'software', 'equipment', 'supplies', 'services', 'other')),
  payee text check (payee is null or length(payee) <= 200),
  billing_cycle text check (billing_cycle in ('one_time', 'monthly', 'quarterly', 'annual')),
  needed_by date,
  -- payout account
  account_name text not null check (length(trim(account_name)) between 2 and 150),
  bank_name text not null check (length(trim(bank_name)) between 2 and 100),
  account_number_encrypted text not null,
  account_number_last4 text not null check (account_number_last4 ~ '^[0-9A-Za-z]{1,4}$'),
  attachment_path text,
  total_amount numeric(12, 2) not null check (total_amount > 0),
  status public.fund_request_status not null default 'pending',
  submitted_at timestamptz not null default now(),
  decided_by uuid references auth.users (id) on delete set null,
  decided_by_name text,
  decided_at timestamptz,
  decision_comment text,
  released_by uuid references auth.users (id) on delete set null,
  released_by_name text,
  released_at timestamptz,
  release_date date,
  amount_released numeric(12, 2) check (amount_released is null or amount_released > 0),
  release_method text check (release_method in ('bank_transfer', 'cash', 'check')),
  release_reference text,
  received_at timestamptz,
  liquidation_due date,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (request_type <> 'travel' or (destination is not null and departure_date is not null
                                      and return_date is not null and return_date >= departure_date)),
  check (request_type <> 'general' or category is not null)
);

create index fund_requests_employee_idx on public.fund_requests (employee_id, submitted_at desc);
create index fund_requests_status_idx on public.fund_requests (status, submitted_at);

create table public.fund_request_items (
  id uuid primary key default gen_random_uuid(),
  fund_request_id uuid not null references public.fund_requests (id) on delete cascade,
  category text not null check (category in
    ('transportation', 'accommodation', 'meals', 'registration', 'communication', 'other', 'item')),
  description text check (description is null or length(description) <= 200),
  amount numeric(12, 2) not null check (amount > 0),
  sort_order integer not null default 0
);

create index fund_request_items_request_idx on public.fund_request_items (fund_request_id);

create trigger fund_requests_updated_at before update on public.fund_requests
for each row execute function private.set_updated_at();
create trigger audit_fund_requests after insert or update or delete on public.fund_requests
for each row execute function private.audit_trigger();
create trigger audit_fund_request_items after insert or update or delete on public.fund_request_items
for each row execute function private.audit_trigger();

alter table public.fund_requests enable row level security;
alter table public.fund_request_items enable row level security;

-- Written only through the functions below.
create policy fund_requests_select on public.fund_requests for select to authenticated
  using (employee_id = private.current_employee_id() or private.has_permission('fund.view_all'));
create policy fund_request_items_select on public.fund_request_items for select to authenticated
  using (exists (
    select 1 from public.fund_requests f
    where f.id = fund_request_id
      and (f.employee_id = private.current_employee_id() or private.has_permission('fund.view_all'))
  ));

create or replace function public.submit_fund_request(p_request jsonb, p_items jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_emp uuid := private.current_employee_id();
  v_type text := p_request ->> 'request_type';
  v_total numeric(12, 2);
  v_id uuid;
  v_no text;
  v_name text;
  v_item jsonb;
  v_i integer := 0;
  v_user uuid;
begin
  if v_emp is null then
    raise exception 'Your login is not linked to an employee record. Ask HR.';
  end if;
  if v_type not in ('travel', 'general') then
    raise exception 'Unknown request type.';
  end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Add at least one amount.';
  end if;
  if jsonb_array_length(p_items) > 30 then
    raise exception 'Too many rows (30 at most).';
  end if;

  select sum((x ->> 'amount')::numeric(12, 2)) into v_total from jsonb_array_elements(p_items) x;
  if v_total is null or v_total <= 0 then
    raise exception 'The total must be more than zero.';
  end if;

  v_no := case v_type when 'travel' then 'TFR-' else 'FR-' end
          || to_char(private.today(), 'YYYY') || '-'
          || lpad(private.next_counter('fund:' || v_type || ':' || to_char(private.today(), 'YYYY'))::text, 5, '0');

  insert into public.fund_requests (
    control_no, request_type, employee_id, purpose,
    destination, departure_date, return_date, mode_of_assignment,
    category, payee, billing_cycle, needed_by,
    account_name, bank_name, account_number_encrypted, account_number_last4,
    attachment_path, total_amount
  ) values (
    v_no, v_type, v_emp, trim(p_request ->> 'purpose'),
    case when v_type = 'travel' then nullif(trim(p_request ->> 'destination'), '') end,
    case when v_type = 'travel' then (p_request ->> 'departure_date')::date end,
    case when v_type = 'travel' then (p_request ->> 'return_date')::date end,
    case when v_type = 'travel' then nullif(p_request ->> 'mode_of_assignment', '') end,
    case when v_type = 'general' then nullif(p_request ->> 'category', '') end,
    case when v_type = 'general' then nullif(trim(p_request ->> 'payee'), '') end,
    case when v_type = 'general' then nullif(p_request ->> 'billing_cycle', '') end,
    case when v_type = 'general' then nullif(p_request ->> 'needed_by', '')::date end,
    trim(p_request ->> 'account_name'), trim(p_request ->> 'bank_name'),
    p_request ->> 'account_number_encrypted', p_request ->> 'account_number_last4',
    nullif(p_request ->> 'attachment_path', ''), v_total
  )
  returning id into v_id;

  for v_item in select * from jsonb_array_elements(p_items) loop
    insert into public.fund_request_items (fund_request_id, category, description, amount, sort_order)
    values (v_id, v_item ->> 'category', nullif(trim(v_item ->> 'description'), ''), (v_item ->> 'amount')::numeric(12, 2), v_i);
    v_i := v_i + 1;
  end loop;

  select first_name || ' ' || last_name into v_name from public.employees where id = v_emp;
  for v_user in select * from private.users_with_permission('fund.approve') loop
    if v_user is distinct from auth.uid() then
      perform private.notify(v_user, 'Fund request ' || v_no || ' needs your approval',
        v_name || ' requested PHP ' || to_char(v_total, 'FM999,999,990.00') || '.', '/funds/' || v_id, 'funds', true);
    end if;
  end loop;

  return v_id;
end;
$$;

create or replace function public.decide_fund_request(p_id uuid, p_decision text, p_comment text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_req public.fund_requests;
  v_owner uuid;
  v_user uuid;
begin
  if not private.has_sensitive_permission('fund.approve') then
    raise exception 'Not allowed.';
  end if;
  if p_decision not in ('approved', 'returned', 'rejected') then
    raise exception 'Unknown decision.';
  end if;
  if p_decision <> 'approved' and coalesce(trim(p_comment), '') = '' then
    raise exception 'Add a comment to return or reject a request.';
  end if;

  select * into v_req from public.fund_requests where id = p_id for update;
  if not found or v_req.status <> 'pending' then
    raise exception 'This request is no longer waiting for approval.';
  end if;
  if v_req.employee_id = private.current_employee_id() then
    raise exception 'You cannot approve your own request.';
  end if;

  update public.fund_requests
  set status = p_decision::public.fund_request_status, decided_by = auth.uid(), decided_at = now(),
      decided_by_name = private.current_user_name(),
      decision_comment = nullif(trim(p_comment), '')
  where id = p_id;

  select user_id into v_owner from public.employees where id = v_req.employee_id;
  perform private.notify(v_owner, 'Fund request ' || v_req.control_no || ' ' || p_decision,
    coalesce(nullif(trim(p_comment), ''), 'Decision by the President / CEO.'), '/funds/' || p_id, 'funds', true);

  if p_decision = 'approved' then
    for v_user in select * from private.users_with_permission('fund.release') loop
      perform private.notify(v_user, 'Fund request ' || v_req.control_no || ' is ready for release',
        'PHP ' || to_char(v_req.total_amount, 'FM999,999,990.00') || ' approved.', '/funds/' || p_id, 'funds', true);
    end loop;
  end if;
end;
$$;

create or replace function public.release_fund_request(
  p_id uuid, p_amount numeric, p_method text, p_reference text, p_release_date date
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_req public.fund_requests;
  v_owner uuid;
begin
  if not private.has_sensitive_permission('fund.release') then
    raise exception 'Not allowed.';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'Enter the amount released.';
  end if;
  if p_method not in ('bank_transfer', 'cash', 'check') then
    raise exception 'Choose how the funds were released.';
  end if;

  select * into v_req from public.fund_requests where id = p_id for update;
  if not found or v_req.status <> 'approved' then
    raise exception 'Only approved requests can be released.';
  end if;
  if v_req.employee_id = private.current_employee_id() then
    raise exception 'You cannot release funds to yourself.';
  end if;

  update public.fund_requests
  set status = 'released', released_by = auth.uid(), released_at = now(),
      released_by_name = private.current_user_name(),
      release_date = coalesce(p_release_date, private.today()),
      amount_released = p_amount, release_method = p_method,
      release_reference = nullif(trim(p_reference), ''),
      liquidation_due = case when request_type = 'travel'
                             then private.add_business_days(return_date, 5) end
  where id = p_id;

  select user_id into v_owner from public.employees where id = v_req.employee_id;
  perform private.notify(v_owner, 'Funds released for ' || v_req.control_no,
    'PHP ' || to_char(p_amount, 'FM999,999,990.00') || ' released. Please confirm receipt.', '/funds/' || p_id, 'funds', true);
end;
$$;

create or replace function public.acknowledge_fund_receipt(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.fund_requests
  set status = 'received', received_at = now()
  where id = p_id and status = 'released' and employee_id = private.current_employee_id();
  if not found then
    raise exception 'Only the requester can confirm receipt of released funds.';
  end if;
end;
$$;

create or replace function public.cancel_fund_request(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.fund_requests
  set status = 'cancelled', cancelled_at = now()
  where id = p_id and status in ('pending', 'returned') and employee_id = private.current_employee_id();
  if not found then
    raise exception 'Only your own pending or returned requests can be cancelled.';
  end if;
end;
$$;

revoke execute on function public.submit_fund_request(jsonb, jsonb) from anon, public;
revoke execute on function public.decide_fund_request(uuid, text, text) from anon, public;
revoke execute on function public.release_fund_request(uuid, numeric, text, text, date) from anon, public;
revoke execute on function public.acknowledge_fund_receipt(uuid) from anon, public;
revoke execute on function public.cancel_fund_request(uuid) from anon, public;
grant execute on function public.submit_fund_request(jsonb, jsonb) to authenticated;
grant execute on function public.decide_fund_request(uuid, text, text) to authenticated;
grant execute on function public.release_fund_request(uuid, numeric, text, text, date) to authenticated;
grant execute on function public.acknowledge_fund_receipt(uuid) to authenticated;
grant execute on function public.cancel_fund_request(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- DTR submissions (one per employee per cut-off)
-- ---------------------------------------------------------------------------
create table public.dtr_submissions (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees (id) on delete cascade,
  period_start date not null,
  period_end date not null,
  days_worked numeric(4, 1) not null check (days_worked between 0 and 31),
  hours_worked numeric(6, 2) check (hours_worked is null or hours_worked between 0 and 400),
  late_minutes integer not null default 0 check (late_minutes between 0 and 20000),
  undertime_minutes integer not null default 0 check (undertime_minutes between 0 and 20000),
  overtime_hours numeric(6, 2) not null default 0 check (overtime_hours between 0 and 300),
  absences numeric(4, 1) not null default 0 check (absences between 0 and 31),
  remarks text check (remarks is null or length(remarks) <= 1000),
  attachment_path text,
  status text not null default 'submitted' check (status in ('submitted', 'verified', 'returned')),
  submitted_by uuid references auth.users (id) on delete set null,
  verified_by uuid references auth.users (id) on delete set null,
  verified_at timestamptz,
  review_comment text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (period_end >= period_start and period_end - period_start <= 31),
  unique (employee_id, period_start, period_end)
);

create index dtr_submissions_period_idx on public.dtr_submissions (period_start, period_end);

create trigger dtr_submissions_updated_at before update on public.dtr_submissions
for each row execute function private.set_updated_at();
create trigger audit_dtr_submissions after insert or update or delete on public.dtr_submissions
for each row execute function private.audit_trigger();

-- Only HR (dtr.manage) verifies or returns; an employee's own edit sends it back for review.
create or replace function private.dtr_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    return new; -- service role / migrations
  end if;
  if private.has_permission('dtr.manage') then
    if new.status in ('verified', 'returned')
       and (tg_op = 'INSERT' or new.status is distinct from old.status) then
      new.verified_by := auth.uid();
      new.verified_at := now();
    end if;
    if tg_op = 'INSERT' then
      new.submitted_by := auth.uid();
    end if;
    return new;
  end if;
  if tg_op = 'UPDATE' and old.status = 'verified' then
    raise exception 'A verified DTR can only be changed by HR.';
  end if;
  new.status := 'submitted';
  new.verified_by := null;
  new.verified_at := null;
  if tg_op = 'INSERT' then
    new.submitted_by := auth.uid();
  end if;
  if tg_op = 'UPDATE' and old.status = 'returned' then
    new.review_comment := null; -- the employee has acted on HR's comment
  end if;
  return new;
end;
$$;

create trigger dtr_submissions_guard before insert or update on public.dtr_submissions
for each row execute function private.dtr_guard();

alter table public.dtr_submissions enable row level security;

create policy dtr_select on public.dtr_submissions for select to authenticated
  using (
    employee_id = private.current_employee_id()
    or private.has_permission('dtr.view_all')
    or private.is_manager_of(employee_id)
  );
create policy dtr_insert on public.dtr_submissions for insert to authenticated
  with check (employee_id = private.current_employee_id() or private.has_permission('dtr.manage'));
create policy dtr_update on public.dtr_submissions for update to authenticated
  using (employee_id = private.current_employee_id() or private.has_permission('dtr.manage'))
  with check (employee_id = private.current_employee_id() or private.has_permission('dtr.manage'));
create policy dtr_delete on public.dtr_submissions for delete to authenticated
  using ((employee_id = private.current_employee_id() and status <> 'verified') or private.has_permission('dtr.manage'));

-- ---------------------------------------------------------------------------
-- Storage: {employee_id}/funds/… and {employee_id}/dtr/…
-- ---------------------------------------------------------------------------
create or replace function private.can_read_employee_file(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.file_employee_id(p_name) is not null and (
    private.file_employee_id(p_name) = private.current_employee_id()
    or private.has_permission('employee.view')
    or (split_part(p_name, '/', 2) = 'leave' and (
          private.has_permission('leave.view_all')
          or private.is_manager_of(private.file_employee_id(p_name))
          or exists (
            select 1 from public.leave_requests r
            where r.attachment_path = p_name
              and r.approval_request_id is not null
              and private.is_approver_on_request(r.approval_request_id)
          )))
    or (split_part(p_name, '/', 2) = 'funds' and private.has_permission('fund.view_all'))
    or (split_part(p_name, '/', 2) = 'dtr' and (
          private.has_permission('dtr.view_all') or private.is_manager_of(private.file_employee_id(p_name))))
  );
$$;

create or replace function private.can_write_employee_file(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.file_employee_id(p_name) is not null and (
    private.has_permission('employee.manage')
    or (split_part(p_name, '/', 2) = 'dtr' and private.has_permission('dtr.manage'))
    or (private.file_employee_id(p_name) = private.current_employee_id()
        and split_part(p_name, '/', 2) in ('leave', 'documents', 'funds', 'dtr'))
  );
$$;
