-- =============================================================================
-- Surepay HRIS — 0016 Fund request account numbers: no app encryption,
-- readable only by the President / CEO and Accounting
--
-- The full payout account number moves to public.fund_request_accounts, which
-- only fund.approve (President / CEO) and fund.release (Accounting) holders
-- can read, and only in an MFA-verified session. Everyone else — requester,
-- HR, other approvers, auditors — sees the last 4 digits on fund_requests.
-- The table has no audit trigger, so the number is not copied to audit_log.
-- =============================================================================

create table public.fund_request_accounts (
  fund_request_id uuid primary key references public.fund_requests (id) on delete cascade,
  account_number text not null check (account_number ~ '^[0-9A-Za-z]{4,34}$'),
  created_at timestamptz not null default now()
);

alter table public.fund_request_accounts enable row level security;

-- Read: President / CEO and Accounting only. No insert/update/delete policies:
-- rows are written by submit_fund_request (security definer) only.
create policy fund_request_accounts_select on public.fund_request_accounts for select to authenticated
  using (private.has_sensitive_permission('fund.approve') or private.has_sensitive_permission('fund.release'));

revoke all on public.fund_request_accounts from anon;

-- The encrypted column is no longer written.
alter table public.fund_requests alter column account_number_encrypted drop not null;

-- Submit: same as 0015, with the account number stored in the restricted table.
create or replace function public.submit_fund_request(p_request jsonb, p_items jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_emp public.employees;
  v_type text := p_request ->> 'request_type';
  v_account text := regexp_replace(coalesce(p_request ->> 'account_number', ''), '[[:space:]-]', '', 'g');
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
  if v_account !~ '^[0-9A-Za-z]{4,34}$' then
    raise exception 'Enter a valid account number.';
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
    account_name, bank_name, account_number_last4,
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
    right(v_account, 4),
    nullif(p_request ->> 'attachment_path', ''), v_total
  )
  returning id into v_id;

  -- Full number in the restricted table (President / CEO and Accounting only).
  insert into public.fund_request_accounts (fund_request_id, account_number) values (v_id, v_account);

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
