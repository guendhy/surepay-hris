-- =============================================================================
-- Surepay HRIS — 0015 Configurable approval flows for fund requests
--
-- Fund requests now go through the same approval engine as leave, so HR /
-- admins can design the route in Settings → Approval flows, e.g.
--   1. Accounting review → 2. President / CEO approval
-- After the last approval the request is "For release" and Accounting releases
-- it (fund.release), as before.
--
-- * approval_flows.fund_type: null = all fund requests, or 'travel' / 'general'
-- * approval_flow_steps.label: optional step name shown to people
-- * Default flow (created here): 1. President / CEO approval — today's behaviour.
-- * Fallback when no step resolves: President / CEO holders, then HR managers,
--   then super admins (the requester never approves their own request).
-- =============================================================================

alter table public.approval_flows
  add column fund_type text check (fund_type is null or fund_type in ('travel', 'general'));
alter table public.approval_flows
  add constraint approval_flows_fund_type_only_for_funds check (fund_type is null or request_type = 'fund');
alter table public.approval_flow_steps
  add column label text check (label is null or length(label) <= 80);

alter table public.fund_requests
  add column approval_request_id uuid references public.approval_requests (id) on delete set null;

-- Default fund flow (only if none exists yet).
do $$
declare
  v_flow uuid;
begin
  if not exists (select 1 from public.approval_flows where request_type = 'fund') then
    insert into public.approval_flows (name, request_type) values ('Default fund request approval', 'fund')
    returning id into v_flow;
    insert into public.approval_flow_steps (flow_id, step_order, approver_kind, role_code, escalate_after_days, label)
    values (v_flow, 1, 'role', 'ceo', 0, 'President / CEO approval');
  end if;
end;
$$;

-- Most specific active fund flow wins; on a tie the newest flow wins.
create or replace function private.find_fund_flow(p_fund_type text, p_department_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select f.id
  from public.approval_flows f
  where f.is_active
    and f.request_type = 'fund'
    and (f.fund_type is null or f.fund_type = p_fund_type)
    and (f.department_id is null or f.department_id = p_department_id)
    and exists (select 1 from public.approval_flow_steps s where s.flow_id = f.id)
  order by (f.fund_type is not null)::int * 2 + (f.department_id is not null)::int desc,
           f.created_at desc
  limit 1;
$$;

-- Display name for a user id (employee name, else profile name, else email).
create or replace function private.user_display_name(p_user uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select e.first_name || ' ' || e.last_name from public.employees e where e.user_id = p_user limit 1),
    (select coalesce(nullif(p.full_name, ''), p.email) from public.profiles p where p.id = p_user)
  );
$$;

-- Engine: dispatch fund decisions as well as leave.
create or replace function private.finalize_approval(
  p_request_id uuid,
  p_status public.approval_status
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_req public.approval_requests;
begin
  update public.approval_requests
  set status = p_status, completed_at = now()
  where id = p_request_id and status = 'pending'
  returning * into v_req;

  if v_req.id is null then
    raise exception 'This request is no longer pending.';
  end if;

  update public.approval_tasks
  set status = (case when p_status = 'cancelled' then 'cancelled' else 'skipped' end)::public.approval_task_status
  where approval_request_id = p_request_id and status = 'pending';

  -- Dispatch to the subject's handler.
  if v_req.request_type = 'leave' then
    perform private.on_leave_decision(v_req.subject_id, p_status);
  elsif v_req.request_type = 'fund' then
    perform private.on_fund_decision(v_req.subject_id, p_status);
  end if;
end;
$$;

-- Engine: same as before, with a fund-specific first fallback (President / CEO).
create or replace function private.advance_approval(p_request_id uuid, p_after_step integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_req public.approval_requests;
  v_step public.approval_flow_steps;
  v_candidates uuid[];
  v_created integer;
begin
  select * into v_req from public.approval_requests where id = p_request_id for update;

  for v_step in
    select * from public.approval_flow_steps
    where flow_id = v_req.flow_id and step_order > p_after_step
    order by step_order
  loop
    select array_agg(a) into v_candidates
    from private.resolve_step_approvers(v_step, v_req.requester_employee_id) a;

    v_created := private.create_approval_tasks(v_req, v_step.step_order, v_candidates, v_step.escalate_after_days);
    if v_created > 0 then
      update public.approval_requests set current_step = v_step.step_order where id = v_req.id;
      return;
    end if;
  end loop;

  -- No further step has an approver.
  if exists (select 1 from public.approval_tasks where approval_request_id = v_req.id and status = 'approved') then
    perform private.finalize_approval(v_req.id, 'approved');
    return;
  end if;

  -- Nobody could be resolved at all.
  if p_after_step < 98 then
    if v_req.request_type = 'fund' then
      select array_agg(u) into v_candidates from private.users_with_permission('fund.approve') u;
      v_created := private.create_approval_tasks(v_req, 98, v_candidates, 0);
      if v_created > 0 then
        update public.approval_requests set current_step = 98 where id = v_req.id;
        return;
      end if;
    end if;

    select array_agg(ur.user_id) into v_candidates
    from public.user_roles ur join public.roles r on r.id = ur.role_id
    where r.code = 'hr_manager';
    v_created := private.create_approval_tasks(v_req, 99, v_candidates, 2);
    if v_created > 0 then
      update public.approval_requests set current_step = 99 where id = v_req.id;
      return;
    end if;

    select array_agg(ur.user_id) into v_candidates
    from public.user_roles ur join public.roles r on r.id = ur.role_id
    where r.code = 'super_admin';
    v_created := private.create_approval_tasks(v_req, 100, v_candidates, 2);
    if v_created > 0 then
      update public.approval_requests set current_step = 100 where id = v_req.id;
      return;
    end if;
  end if;

  raise exception 'No approver could be found for this request. Ask HR to set your supervisor or approval flow.';
end;
$$;

-- Fund outcome: record who decided, move the request on, notify.
create or replace function private.on_fund_decision(p_fund_id uuid, p_status public.approval_status)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_req public.fund_requests;
  v_task public.approval_tasks;
  v_owner uuid;
  v_user uuid;
begin
  if p_status = 'cancelled' then
    return; -- cancel_fund_request already updated the request
  end if;
  select * into v_req from public.fund_requests where id = p_fund_id for update;
  if not found or v_req.status <> 'pending' then
    return;
  end if;

  select t.* into v_task from public.approval_tasks t
  where t.approval_request_id = v_req.approval_request_id and t.acted_at is not null
  order by t.acted_at desc limit 1;

  update public.fund_requests
  set status = p_status::text::public.fund_request_status,
      decided_by = v_task.acted_by,
      decided_by_name = private.user_display_name(v_task.acted_by),
      decided_at = coalesce(v_task.acted_at, now()),
      decision_comment = v_task.comment
  where id = p_fund_id;

  select user_id into v_owner from public.employees where id = v_req.employee_id;
  perform private.notify(v_owner, 'Fund request ' || v_req.control_no || ' ' || p_status::text,
    coalesce(v_task.comment, case when p_status = 'approved' then 'Approved. Accounting will release the funds.' else 'See the request for details.' end),
    '/funds/' || p_fund_id, 'funds', true);

  if p_status = 'approved' then
    for v_user in select * from private.users_with_permission('fund.release') loop
      perform private.notify(v_user, 'Fund request ' || v_req.control_no || ' is ready for release',
        'PHP ' || to_char(v_req.total_amount, 'FM999,999,990.00') || ' approved.', '/funds/' || p_fund_id, 'funds', true);
    end loop;
  end if;
end;
$$;

-- Submit: same as 0013, but the approval goes through the configured flow.
create or replace function public.submit_fund_request(p_request jsonb, p_items jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_emp public.employees;
  v_type text := p_request ->> 'request_type';
  v_total numeric(12, 2);
  v_id uuid;
  v_no text;
  v_item jsonb;
  v_i integer := 0;
  v_approval uuid;
begin
  select * into v_emp from public.employees where id = private.current_employee_id();
  if v_emp.id is null then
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
    v_no, v_type, v_emp.id, trim(p_request ->> 'purpose'),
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

  insert into public.approval_requests (request_type, subject_id, requester_employee_id, requester_user_id, flow_id, summary)
  values ('fund', v_id, v_emp.id, v_emp.user_id, private.find_fund_flow(v_type, v_emp.department_id),
          case v_type when 'travel' then 'Travel fund request ' else 'Fund request ' end || v_no || ' — '
          || v_emp.first_name || ' ' || v_emp.last_name || ' — PHP ' || to_char(v_total, 'FM999,999,990.00'))
  returning id into v_approval;
  update public.fund_requests set approval_request_id = v_approval where id = v_id;
  perform private.advance_approval(v_approval, 0);

  return v_id;
end;
$$;

-- Decide from the fund page: acts on the caller's pending task for this request.
create or replace function public.decide_fund_request(p_id uuid, p_decision text, p_comment text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_req public.fund_requests;
  v_task uuid;
begin
  if private.user_requires_mfa(auth.uid()) and not private.is_aal2() then
    raise exception 'Not allowed. Complete two-factor verification first.';
  end if;
  select * into v_req from public.fund_requests where id = p_id;
  if not found or v_req.status <> 'pending' or v_req.approval_request_id is null then
    raise exception 'This request is no longer waiting for approval.';
  end if;
  if v_req.employee_id = private.current_employee_id() then
    raise exception 'You cannot approve your own request.';
  end if;
  select t.id into v_task from public.approval_tasks t
  where t.approval_request_id = v_req.approval_request_id and t.status = 'pending'
    and (t.approver_user_id = auth.uid() or private.has_permission('approvals.override'))
  order by (t.approver_user_id = auth.uid()) desc
  limit 1;
  if v_task is null then
    raise exception 'Not allowed. You are not an approver at this step.';
  end if;
  perform public.act_on_approval_task(v_task, p_decision, p_comment);
end;
$$;

create or replace function public.cancel_fund_request(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_req public.fund_requests;
begin
  update public.fund_requests
  set status = 'cancelled', cancelled_at = now()
  where id = p_id and status in ('pending', 'returned') and employee_id = private.current_employee_id()
  returning * into v_req;
  if not found then
    raise exception 'Only your own pending or returned requests can be cancelled.';
  end if;
  if v_req.approval_request_id is not null
     and exists (select 1 from public.approval_requests where id = v_req.approval_request_id and status = 'pending') then
    perform private.finalize_approval(v_req.approval_request_id, 'cancelled');
  end if;
end;
$$;

-- Approval trail for a request: planned steps and every task, with names.
create or replace function public.get_approval_trail(p_request_id uuid)
returns table (
  step_order integer,
  step_label text,
  approver_name text,
  status text,
  comment text,
  acted_at timestamptz,
  is_current boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_req public.approval_requests;
begin
  select * into v_req from public.approval_requests where id = p_request_id;
  if not found then
    return;
  end if;
  if not (
    v_req.requester_user_id = auth.uid()
    or private.is_approver_on_request(p_request_id)
    or private.has_permission('approvals.view_all')
    or (v_req.request_type = 'fund' and private.has_permission('fund.view_all'))
  ) then
    raise exception 'Not allowed.';
  end if;

  return query
  select t.step_order,
         coalesce(s.label, case
           when t.step_order = 98 then 'President / CEO (no other approver)'
           when t.step_order >= 99 then 'HR (no other approver)'
           when s.approver_kind = 'role' then (select r.name from public.roles r where r.code = s.role_code)
           else initcap(replace(s.approver_kind::text, '_', ' ')) end),
         private.user_display_name(coalesce(t.acted_by, t.approver_user_id)),
         t.status::text, t.comment, t.acted_at,
         (t.status = 'pending' and v_req.status = 'pending')
  from public.approval_tasks t
  left join public.approval_flow_steps s on s.flow_id = v_req.flow_id and s.step_order = t.step_order
  where t.approval_request_id = p_request_id
    and (t.status <> 'skipped' or t.acted_at is not null)
  union all
  -- Steps not reached yet.
  select s.step_order,
         coalesce(s.label, case when s.approver_kind = 'role' then (select r.name from public.roles r where r.code = s.role_code)
                                else initcap(replace(s.approver_kind::text, '_', ' ')) end),
         null::text, 'upcoming', null::text, null::timestamptz, false
  from public.approval_flow_steps s
  where v_req.status = 'pending' and s.flow_id = v_req.flow_id and s.step_order > v_req.current_step
  order by 1, 6 nulls last;
end;
$$;

revoke execute on function public.get_approval_trail(uuid) from anon, public;
grant execute on function public.get_approval_trail(uuid) to authenticated;

-- Approvers at any step can read the request, its items and its attachment.
drop policy fund_requests_select on public.fund_requests;
create policy fund_requests_select on public.fund_requests for select to authenticated
  using (
    employee_id = private.current_employee_id()
    or private.has_permission('fund.view_all')
    or (approval_request_id is not null and private.is_approver_on_request(approval_request_id))
  );
drop policy fund_request_items_select on public.fund_request_items;
create policy fund_request_items_select on public.fund_request_items for select to authenticated
  using (exists (
    select 1 from public.fund_requests f
    where f.id = fund_request_id
      and (f.employee_id = private.current_employee_id()
           or private.has_permission('fund.view_all')
           or (f.approval_request_id is not null and private.is_approver_on_request(f.approval_request_id)))
  ));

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
    or (split_part(p_name, '/', 2) = 'funds' and (
          private.has_permission('fund.view_all')
          or exists (
            select 1 from public.fund_requests f
            where f.attachment_path = p_name
              and f.approval_request_id is not null
              and private.is_approver_on_request(f.approval_request_id)
          )))
    or (split_part(p_name, '/', 2) = 'dtr' and (
          private.has_permission('dtr.view_all') or private.is_manager_of(private.file_employee_id(p_name))))
  );
$$;
