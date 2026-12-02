-- =============================================================================
-- Surepay HRIS — 0012 Company calendar
-- * company_events: HR-published events (Christmas party, town hall, training)
--   for everyone, one department or one location.
-- * employee_day_statuses: optional "where am I" entries an employee (or HR on
--   their behalf) sets for a date range — business travel, client visit,
--   work from home, training, other.
-- * get_company_calendar(): one feed for the calendar page — leave, statuses,
--   events and holidays. Leave of people outside your team shows only as
--   "On leave" (no leave type), approved only, so sick/maternity/VAWC leave
--   stays private.
-- =============================================================================

insert into public.permissions (code, module, description) values
  ('calendar.manage', 'calendar', 'Publish company events on the calendar')
on conflict (code) do nothing;

insert into public.role_permissions (role_id, permission_code)
select r.id, 'calendar.manage' from public.roles r where r.code in ('hr_manager', 'hr_staff')
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- Company events
-- ---------------------------------------------------------------------------
create table public.company_events (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(trim(title)) between 3 and 150),
  category text not null default 'event'
    check (category in ('event', 'meeting', 'training', 'deadline', 'other')),
  description text check (description is null or length(description) <= 2000),
  venue text check (venue is null or length(venue) <= 200),
  starts_on date not null,
  ends_on date not null,
  start_time time,
  end_time time,
  audience text not null default 'all' check (audience in ('all', 'department', 'location')),
  department_id uuid references public.departments (id) on delete cascade,
  location_id uuid references public.locations (id) on delete cascade,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_on >= starts_on),
  check (ends_on - starts_on <= 31),
  check (end_time is null or start_time is null or starts_on <> ends_on or end_time > start_time),
  check (audience <> 'department' or department_id is not null),
  check (audience <> 'location' or location_id is not null)
);

create index company_events_dates_idx on public.company_events (starts_on, ends_on);

create trigger company_events_updated_at before update on public.company_events
for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------------------
-- Day statuses (optional; one person can have several, e.g. travel then WFH)
-- ---------------------------------------------------------------------------
create table public.employee_day_statuses (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees (id) on delete cascade,
  status_type text not null
    check (status_type in ('travel', 'client_visit', 'work_from_home', 'training', 'other')),
  starts_on date not null,
  ends_on date not null,
  destination text check (destination is null or length(destination) <= 120),
  purpose text check (purpose is null or length(purpose) <= 300),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_on >= starts_on),
  check (ends_on - starts_on <= 92),
  check (status_type not in ('travel', 'client_visit') or length(trim(coalesce(destination, ''))) > 0),
  check (status_type <> 'other' or length(trim(coalesce(purpose, ''))) > 0)
);

create index employee_day_statuses_dates_idx on public.employee_day_statuses (starts_on, ends_on);
create index employee_day_statuses_employee_idx on public.employee_day_statuses (employee_id);

create trigger employee_day_statuses_updated_at before update on public.employee_day_statuses
for each row execute function private.set_updated_at();

create trigger audit_company_events after insert or update or delete on public.company_events
for each row execute function private.audit_trigger();
create trigger audit_employee_day_statuses after insert or update or delete on public.employee_day_statuses
for each row execute function private.audit_trigger();

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
alter table public.company_events enable row level security;
alter table public.employee_day_statuses enable row level security;

create policy company_events_select on public.company_events for select to authenticated
  using (
    private.has_permission('calendar.manage')
    or audience = 'all'
    or (audience = 'department' and department_id = (
          select e.department_id from public.employees e where e.id = private.current_employee_id()))
    or (audience = 'location' and location_id = (
          select e.location_id from public.employees e where e.id = private.current_employee_id()))
  );
create policy company_events_write on public.company_events for all to authenticated
  using (private.has_permission('calendar.manage'))
  with check (private.has_permission('calendar.manage'));

-- Statuses are meant to be seen by everyone ("who is where today").
create policy day_statuses_select on public.employee_day_statuses for select to authenticated
  using (true);
create policy day_statuses_insert on public.employee_day_statuses for insert to authenticated
  with check (employee_id = private.current_employee_id() or private.has_permission('employee.manage'));
create policy day_statuses_update on public.employee_day_statuses for update to authenticated
  using (employee_id = private.current_employee_id() or private.has_permission('employee.manage'))
  with check (employee_id = private.current_employee_id() or private.has_permission('employee.manage'));
create policy day_statuses_delete on public.employee_day_statuses for delete to authenticated
  using (employee_id = private.current_employee_id() or private.has_permission('employee.manage'));

-- ---------------------------------------------------------------------------
-- Calendar feed
-- ---------------------------------------------------------------------------
create or replace function public.get_company_calendar(p_from date, p_to date, p_department_id uuid default null)
returns table (
  kind text,              -- leave | status | event | holiday
  item_id uuid,
  employee_id uuid,
  employee_name text,
  department_name text,
  title text,             -- leave type / status type / event title / holiday name
  detail text,            -- destination + purpose / venue + time / holiday type
  color text,
  start_date date,
  end_date date,
  day_portion text,
  status text,            -- leave status; null otherwise
  is_mine boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_me uuid := private.current_employee_id();
  v_dept uuid;
  v_sup uuid;
  v_loc uuid;
  v_hr boolean := private.has_permission('leave.view_all');
begin
  if auth.uid() is null then
    raise exception 'Not signed in.';
  end if;
  if p_to < p_from or p_to - p_from > 62 then
    raise exception 'Choose a range of up to 62 days.';
  end if;

  select e.department_id, e.supervisor_id, e.location_id into v_dept, v_sup, v_loc
  from public.employees e where e.id = v_me;

  -- Leave: full detail for yourself, your team, people you manage and HR;
  -- everyone else sees approved leave as "On leave" only.
  return query
  select 'leave'::text, r.id, e.id, e.first_name || ' ' || e.last_name, d.name,
         case when t.full_detail then lt.name else 'On leave' end,
         null::text,
         case when t.full_detail then lt.color else '#64748b' end,
         r.start_date, r.end_date, r.day_portion::text, r.status::text, e.id = v_me
  from public.leave_requests r
  join public.employees e on e.id = r.employee_id
  join public.leave_types lt on lt.id = r.leave_type_id
  left join public.departments d on d.id = e.department_id
  cross join lateral (
    select (
      e.id = v_me
      or v_hr
      or (v_dept is not null and e.department_id = v_dept)
      or (v_sup is not null and e.supervisor_id = v_sup)
      or private.is_manager_of(e.id)
    ) as full_detail
  ) t
  where r.start_date <= p_to and r.end_date >= p_from
    and (r.status = 'approved' or (r.status = 'pending' and t.full_detail))
    and (p_department_id is null or e.department_id = p_department_id)
    and e.archived_at is null;

  return query
  select 'status'::text, s.id, e.id, e.first_name || ' ' || e.last_name, d.name,
         s.status_type,
         nullif(concat_ws(' — ', s.destination, s.purpose), ''),
         case s.status_type
           when 'travel' then '#0B7A1A'
           when 'client_visit' then '#0369a1'
           when 'work_from_home' then '#7c3aed'
           when 'training' then '#b45309'
           else '#475569' end,
         s.starts_on, s.ends_on, 'full'::text, null::text, e.id = v_me
  from public.employee_day_statuses s
  join public.employees e on e.id = s.employee_id
  left join public.departments d on d.id = e.department_id
  where s.starts_on <= p_to and s.ends_on >= p_from
    and (p_department_id is null or e.department_id = p_department_id)
    and e.archived_at is null
    and e.employment_status <> 'separated';

  return query
  select 'event'::text, ev.id, null::uuid, null::text,
         case ev.audience when 'department' then dd.name when 'location' then ll.name else null end,
         ev.title,
         nullif(concat_ws(' · ',
           ev.venue,
           case when ev.start_time is not null
                then to_char(ev.start_time, 'HH12:MI AM')
                     || coalesce('–' || to_char(ev.end_time, 'HH12:MI AM'), '')
           end), ''),
         '#FABC05',
         ev.starts_on, ev.ends_on, 'full'::text, ev.category, false
  from public.company_events ev
  left join public.departments dd on dd.id = ev.department_id
  left join public.locations ll on ll.id = ev.location_id
  where ev.starts_on <= p_to and ev.ends_on >= p_from
    and (
      private.has_permission('calendar.manage')
      or ev.audience = 'all'
      or (ev.audience = 'department' and ev.department_id = v_dept)
      or (ev.audience = 'location' and ev.location_id = v_loc)
    );

  return query
  select 'holiday'::text, h.id, null::uuid, null::text, null::text,
         h.name, h.holiday_type::text, '#7A4B00',
         h.holiday_date, h.holiday_date, 'full'::text, null::text, false
  from public.holidays h
  where h.holiday_date between p_from and p_to
    and (h.location_id is null or h.location_id = v_loc);
end;
$$;

revoke execute on function public.get_company_calendar(date, date, uuid) from anon, public;
grant execute on function public.get_company_calendar(date, date, uuid) to authenticated;
