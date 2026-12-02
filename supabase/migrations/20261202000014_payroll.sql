-- =============================================================================
-- Surepay HRIS — 0014 Payroll (semi-monthly cut-offs)
--
--   HR encodes each employee's contract salary (IDs & pay → Compensation).
--   Accounting creates a payroll run for a cut-off: one line per active employee
--   with compensation, basic pay computed from the rate and the cut-off's DTR,
--   plus suggested DTR adjustments (absences, late/undertime, overtime).
--   Accounting adds deductions (SSS, PhilHealth, Pag-IBIG, tax, loans …) and
--   additions (reimbursements, allowances …), then submits it.
--   President / CEO approves or returns → Accounting releases → employees get
--   their payslips.
--
-- Rates (Philippine practice, editable by Accounting per line):
--   monthly-rated: basic per cut-off = monthly ÷ 2;
--                  daily rate = monthly × 12 ÷ 261; hourly = daily ÷ 8
--   daily-rated:   basic = daily rate × days worked (DTR); hourly = daily ÷ 8
--   overtime (regular day) = hourly × 1.25 × OT hours
-- Statutory contributions and withholding tax are entered by Accounting (tables
-- change yearly), never guessed by the system.
-- =============================================================================

insert into public.permissions (code, module, description) values
  ('payroll.manage',   'payroll', 'Prepare payroll runs: deductions and additions (MFA required)'),
  ('payroll.approve',  'payroll', 'Approve or return payroll runs (President / CEO, MFA required)'),
  ('payroll.release',  'payroll', 'Release approved payroll (Accounting, MFA required)'),
  ('payroll.view_all', 'payroll', 'View every payroll run and payslip (MFA required)')
on conflict (code) do nothing;

insert into public.role_permissions (role_id, permission_code)
select r.id, p.code
from public.roles r
join lateral (values
  ('accounting',      array['payroll.manage', 'payroll.release', 'payroll.view_all']),
  ('payroll_officer', array['payroll.manage', 'payroll.view_all']),
  ('ceo',             array['payroll.approve', 'payroll.view_all']),
  ('auditor',         array['payroll.view_all'])
) as m(role_code, perms) on m.role_code = r.code
cross join lateral unnest(m.perms) as perm(code)
join public.permissions p on p.code = perm.code
on conflict do nothing;

create type public.payroll_status as enum ('draft', 'pending_approval', 'approved', 'returned', 'released', 'cancelled');

create table public.payroll_runs (
  id uuid primary key default gen_random_uuid(),
  run_no text not null unique,
  period_start date not null,
  period_end date not null,
  pay_date date not null,
  status public.payroll_status not null default 'draft',
  notes text check (notes is null or length(notes) <= 1000),
  created_by uuid references auth.users (id) on delete set null,
  created_by_name text,
  submitted_at timestamptz,
  decided_by uuid references auth.users (id) on delete set null,
  decided_by_name text,
  decided_at timestamptz,
  decision_comment text,
  released_by uuid references auth.users (id) on delete set null,
  released_by_name text,
  released_at timestamptz,
  release_reference text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (period_end >= period_start and period_end - period_start <= 31)
);

-- One live run per cut-off.
create unique index payroll_runs_period_uidx on public.payroll_runs (period_start, period_end)
  where status <> 'cancelled';

create table public.payroll_lines (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.payroll_runs (id) on delete cascade,
  employee_id uuid not null references public.employees (id) on delete restrict,
  employee_name text not null,
  department_name text,
  position_title text,
  pay_type public.pay_type not null,
  rate numeric(15, 2) not null check (rate >= 0),
  daily_rate numeric(15, 4) not null,
  hourly_rate numeric(15, 4) not null,
  basic_pay numeric(15, 2) not null check (basic_pay >= 0),
  has_dtr boolean not null default false,
  dtr_verified boolean not null default false,
  days_worked numeric(4, 1),
  absences numeric(4, 1),
  late_minutes integer,
  undertime_minutes integer,
  overtime_hours numeric(6, 2),
  bank_name text,
  bank_account_last4 text,
  unique (run_id, employee_id)
);

create index payroll_lines_employee_idx on public.payroll_lines (employee_id);

create table public.payroll_adjustments (
  id uuid primary key default gen_random_uuid(),
  line_id uuid not null references public.payroll_lines (id) on delete cascade,
  kind text not null check (kind in ('addition', 'deduction')),
  code text not null check (code in (
    'overtime', 'allowance', 'reimbursement', 'holiday_pay', 'night_differential', 'bonus', 'other_addition',
    'sss', 'philhealth', 'pagibig', 'withholding_tax', 'absences', 'late_undertime', 'loan',
    'cash_advance', 'other_deduction')),
  description text check (description is null or length(description) <= 200),
  amount numeric(15, 2) not null check (amount > 0),
  is_auto boolean not null default false,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

create index payroll_adjustments_line_idx on public.payroll_adjustments (line_id);

create trigger payroll_runs_updated_at before update on public.payroll_runs
for each row execute function private.set_updated_at();
create trigger audit_payroll_runs after insert or update or delete on public.payroll_runs
for each row execute function private.audit_trigger();
create trigger audit_payroll_lines after insert or update or delete on public.payroll_lines
for each row execute function private.audit_trigger();
create trigger audit_payroll_adjustments after insert or update or delete on public.payroll_adjustments
for each row execute function private.audit_trigger();

-- Totals per line (RLS of the underlying tables applies).
create view public.payroll_line_totals with (security_invoker = true) as
select l.id as line_id, l.run_id, l.employee_id,
       l.basic_pay,
       coalesce(sum(a.amount) filter (where a.kind = 'addition'), 0)::numeric(15, 2) as additions,
       coalesce(sum(a.amount) filter (where a.kind = 'deduction'), 0)::numeric(15, 2) as deductions,
       (l.basic_pay + coalesce(sum(a.amount) filter (where a.kind = 'addition'), 0))::numeric(15, 2) as gross_pay,
       (l.basic_pay + coalesce(sum(a.amount) filter (where a.kind = 'addition'), 0)
                    - coalesce(sum(a.amount) filter (where a.kind = 'deduction'), 0))::numeric(15, 2) as net_pay
from public.payroll_lines l
left join public.payroll_adjustments a on a.line_id = l.id
group by l.id;

create or replace function private.payroll_editable(p_line uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.payroll_lines l join public.payroll_runs r on r.id = l.run_id
    where l.id = p_line and r.status in ('draft', 'returned')
  );
$$;

create or replace function private.can_see_payroll_line(p_line uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.has_sensitive_permission('payroll.view_all')
      or exists (
        select 1 from public.payroll_lines l join public.payroll_runs r on r.id = l.run_id
        where l.id = p_line and l.employee_id = private.current_employee_id() and r.status = 'released'
      );
$$;

alter table public.payroll_runs enable row level security;
alter table public.payroll_lines enable row level security;
alter table public.payroll_adjustments enable row level security;

create policy payroll_runs_select on public.payroll_runs for select to authenticated
  using (
    private.has_sensitive_permission('payroll.view_all')
    or (status = 'released' and exists (
          select 1 from public.payroll_lines l where l.run_id = payroll_runs.id and l.employee_id = private.current_employee_id()))
  );
create policy payroll_lines_select on public.payroll_lines for select to authenticated
  using (private.can_see_payroll_line(id));
create policy payroll_adjustments_select on public.payroll_adjustments for select to authenticated
  using (private.can_see_payroll_line(line_id));
-- Accounting / Payroll edit adjustments while the run is a draft or returned.
create policy payroll_adjustments_insert on public.payroll_adjustments for insert to authenticated
  with check (private.has_sensitive_permission('payroll.manage') and private.payroll_editable(line_id));
create policy payroll_adjustments_delete on public.payroll_adjustments for delete to authenticated
  using (private.has_sensitive_permission('payroll.manage') and private.payroll_editable(line_id));

-- ---------------------------------------------------------------------------
-- Workflow functions
-- ---------------------------------------------------------------------------
create or replace function public.create_payroll_run(p_start date, p_end date, p_pay_date date, p_notes text default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_no text;
  e record;
  v_line uuid;
  v_daily numeric(15, 4);
  v_hourly numeric(15, 4);
  v_basic numeric(15, 2);
  v_amt numeric(15, 2);
  v_allow jsonb;
begin
  if not private.has_sensitive_permission('payroll.manage') then
    raise exception 'Not allowed.';
  end if;
  if p_end < p_start or p_end - p_start > 31 then
    raise exception 'Choose a cut-off of up to 31 days.';
  end if;
  if exists (select 1 from public.payroll_runs where period_start = p_start and period_end = p_end and status <> 'cancelled') then
    raise exception 'A payroll run for this cut-off already exists. Open it, or cancel it first.';
  end if;

  v_no := 'PR-' || to_char(p_end, 'YYYY') || '-'
          || lpad(private.next_counter('payroll:' || to_char(p_end, 'YYYY'))::text, 4, '0');

  insert into public.payroll_runs (run_no, period_start, period_end, pay_date, notes, created_by, created_by_name)
  values (v_no, p_start, p_end, coalesce(p_pay_date, p_end), nullif(trim(p_notes), ''), auth.uid(), private.current_user_name())
  returning id into v_id;

  for e in
    select emp.id, emp.first_name || ' ' || emp.last_name as name, d.name as dept, pos.title,
           c.pay_type, c.basic_salary, c.allowances, c.bank_name, c.bank_account_last4,
           t.id is not null as has_dtr, coalesce(t.status = 'verified', false) as verified,
           t.days_worked, t.absences, t.late_minutes, t.undertime_minutes, t.overtime_hours
    from public.employees emp
    join public.employee_compensation c on c.employee_id = emp.id and c.effective_date <= p_end
    left join public.departments d on d.id = emp.department_id
    left join public.positions pos on pos.id = emp.position_id
    left join lateral (
      select * from public.dtr_submissions s
      where s.employee_id = emp.id and s.period_start <= p_end and s.period_end >= p_start
      order by (s.status = 'verified') desc, s.updated_at desc limit 1
    ) t on true
    where emp.archived_at is null
      and emp.employment_status <> 'separated'
      and emp.date_hired <= p_end
  loop
    if e.pay_type = 'monthly' then
      v_daily := round(e.basic_salary * 12 / 261, 4);
      v_basic := round(e.basic_salary / 2, 2);
    else
      v_daily := e.basic_salary;
      v_basic := round(e.basic_salary * coalesce(e.days_worked, 0), 2);
    end if;
    v_hourly := round(v_daily / 8, 4);

    insert into public.payroll_lines (
      run_id, employee_id, employee_name, department_name, position_title, pay_type, rate, daily_rate, hourly_rate,
      basic_pay, has_dtr, dtr_verified, days_worked, absences, late_minutes, undertime_minutes, overtime_hours,
      bank_name, bank_account_last4)
    values (
      v_id, e.id, e.name, e.dept, e.title, e.pay_type, e.basic_salary, v_daily, v_hourly,
      v_basic, e.has_dtr, e.verified, e.days_worked, e.absences, e.late_minutes, e.undertime_minutes, e.overtime_hours,
      e.bank_name, e.bank_account_last4)
    returning id into v_line;

    -- Suggested adjustments from the DTR (Accounting can remove or change them).
    if e.pay_type = 'monthly' and coalesce(e.absences, 0) > 0 then
      v_amt := round(v_daily * e.absences, 2);
      if v_amt > 0 then
        insert into public.payroll_adjustments (line_id, kind, code, description, amount, is_auto)
        values (v_line, 'deduction', 'absences', e.absences || ' day(s) absent per DTR', v_amt, true);
      end if;
    end if;
    if coalesce(e.late_minutes, 0) + coalesce(e.undertime_minutes, 0) > 0 then
      v_amt := round(v_hourly / 60 * (coalesce(e.late_minutes, 0) + coalesce(e.undertime_minutes, 0)), 2);
      if v_amt > 0 then
        insert into public.payroll_adjustments (line_id, kind, code, description, amount, is_auto)
        values (v_line, 'deduction', 'late_undertime',
                (coalesce(e.late_minutes, 0) + coalesce(e.undertime_minutes, 0)) || ' min late/undertime per DTR', v_amt, true);
      end if;
    end if;
    if coalesce(e.overtime_hours, 0) > 0 then
      v_amt := round(v_hourly * 1.25 * e.overtime_hours, 2);
      if v_amt > 0 then
        insert into public.payroll_adjustments (line_id, kind, code, description, amount, is_auto)
        values (v_line, 'addition', 'overtime', e.overtime_hours || ' OT hour(s) × 125% per DTR', v_amt, true);
      end if;
    end if;
    -- Monthly allowances from the contract: half per cut-off.
    for v_allow in select * from jsonb_array_elements(coalesce(e.allowances, '[]'::jsonb)) loop
      v_amt := round(coalesce((v_allow ->> 'amount')::numeric, 0) / 2, 2);
      if v_amt > 0 then
        insert into public.payroll_adjustments (line_id, kind, code, description, amount, is_auto)
        values (v_line, 'addition', 'allowance', coalesce(v_allow ->> 'name', 'Allowance'), v_amt, true);
      end if;
    end loop;
  end loop;

  return v_id;
end;
$$;

create or replace function public.submit_payroll_run(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run public.payroll_runs;
  v_user uuid;
begin
  if not private.has_sensitive_permission('payroll.manage') then
    raise exception 'Not allowed.';
  end if;
  update public.payroll_runs set status = 'pending_approval', submitted_at = now()
  where id = p_id and status in ('draft', 'returned')
  returning * into v_run;
  if not found then
    raise exception 'Only a draft or returned payroll can be submitted.';
  end if;
  if not exists (select 1 from public.payroll_lines where run_id = p_id) then
    raise exception 'This payroll has no employees.';
  end if;
  for v_user in select * from private.users_with_permission('payroll.approve') loop
    perform private.notify(v_user, 'Payroll ' || v_run.run_no || ' needs your approval',
      'Cut-off ' || to_char(v_run.period_start, 'DD Mon') || '–' || to_char(v_run.period_end, 'DD Mon YYYY') || '.',
      '/payroll/' || p_id, 'payroll', true);
  end loop;
end;
$$;

create or replace function public.decide_payroll_run(p_id uuid, p_decision text, p_comment text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run public.payroll_runs;
  v_user uuid;
begin
  if not private.has_sensitive_permission('payroll.approve') then
    raise exception 'Not allowed.';
  end if;
  if p_decision not in ('approved', 'returned') then
    raise exception 'Unknown decision.';
  end if;
  if p_decision = 'returned' and coalesce(trim(p_comment), '') = '' then
    raise exception 'Add a comment to return the payroll.';
  end if;
  update public.payroll_runs
  set status = p_decision::public.payroll_status, decided_by = auth.uid(), decided_by_name = private.current_user_name(),
      decided_at = now(), decision_comment = nullif(trim(p_comment), '')
  where id = p_id and status = 'pending_approval'
  returning * into v_run;
  if not found then
    raise exception 'This payroll is not waiting for approval.';
  end if;
  for v_user in select * from private.users_with_permission(case when p_decision = 'approved' then 'payroll.release' else 'payroll.manage' end) loop
    perform private.notify(v_user, 'Payroll ' || v_run.run_no || ' ' || p_decision,
      coalesce(nullif(trim(p_comment), ''), case when p_decision = 'approved' then 'Ready for release.' else 'Returned for changes.' end),
      '/payroll/' || p_id, 'payroll', true);
  end loop;
end;
$$;

create or replace function public.release_payroll_run(p_id uuid, p_reference text, p_release_date date default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run public.payroll_runs;
  v_line record;
begin
  if not private.has_sensitive_permission('payroll.release') then
    raise exception 'Not allowed.';
  end if;
  update public.payroll_runs
  set status = 'released', released_by = auth.uid(), released_by_name = private.current_user_name(),
      released_at = coalesce(p_release_date::timestamptz, now()), release_reference = nullif(trim(p_reference), '')
  where id = p_id and status = 'approved'
  returning * into v_run;
  if not found then
    raise exception 'Only an approved payroll can be released.';
  end if;
  for v_line in
    select l.id, e.user_id from public.payroll_lines l join public.employees e on e.id = l.employee_id
    where l.run_id = p_id and e.user_id is not null
  loop
    perform private.notify(v_line.user_id, 'Your payslip is ready',
      'Pay for ' || to_char(v_run.period_start, 'DD Mon') || '–' || to_char(v_run.period_end, 'DD Mon YYYY') || ' has been released.',
      '/me/payslips/' || v_line.id, 'payroll', false);
  end loop;
end;
$$;

create or replace function public.cancel_payroll_run(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.has_sensitive_permission('payroll.manage') then
    raise exception 'Not allowed.';
  end if;
  update public.payroll_runs set status = 'cancelled' where id = p_id and status in ('draft', 'returned');
  if not found then
    raise exception 'Only a draft or returned payroll can be cancelled.';
  end if;
end;
$$;

revoke execute on function public.create_payroll_run(date, date, date, text) from anon, public;
revoke execute on function public.submit_payroll_run(uuid) from anon, public;
revoke execute on function public.decide_payroll_run(uuid, text, text) from anon, public;
revoke execute on function public.release_payroll_run(uuid, text, date) from anon, public;
revoke execute on function public.cancel_payroll_run(uuid) from anon, public;
grant execute on function public.create_payroll_run(date, date, date, text) to authenticated;
grant execute on function public.submit_payroll_run(uuid) to authenticated;
grant execute on function public.decide_payroll_run(uuid, text, text) to authenticated;
grant execute on function public.release_payroll_run(uuid, text, date) to authenticated;
grant execute on function public.cancel_payroll_run(uuid) to authenticated;
