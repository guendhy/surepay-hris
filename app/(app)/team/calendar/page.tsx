import type { Metadata } from "next";
import Link from "next/link";
import { addMonths, eachDayOfInterval, endOfMonth, format, getISODay, parseISO, startOfMonth } from "date-fns";
import { can, requireUser } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { getOrgOptions } from "@/lib/data/options";
import { todayManila } from "@/lib/format";
import { DAY_STATUS_TYPES, dayStatusLabel, eventCategoryLabel, type CalendarItem } from "@/lib/calendar";
import { Button, Card, CardHeader, PageHeader, Select, buttonClass } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Calendar" };

const SHOW = [
  { value: "all", label: "Everything" },
  { value: "leave", label: "Leave" },
  { value: "status", label: "Travel & status" },
  { value: "event", label: "Events & holidays" },
] as const;

const KIND_ORDER: Record<CalendarItem["kind"], number> = { holiday: 0, event: 1, status: 2, leave: 3 };

function chipText(item: CalendarItem): string {
  if (item.kind === "event" || item.kind === "holiday") return item.title;
  const first = item.employee_name?.split(" ")[0] ?? "";
  if (item.kind === "status") {
    const where = item.detail?.split(" — ")[0];
    return `${first} · ${dayStatusLabel(item.title, "short")}${where && item.title !== "work_from_home" ? ` ${where}` : ""}`;
  }
  return `${first}${item.day_portion !== "full" ? ` (${item.day_portion.toUpperCase()})` : ""}`;
}

function fullText(item: CalendarItem): string {
  switch (item.kind) {
    case "holiday":
      return `${item.title} (holiday)`;
    case "event":
      return `${item.title} — ${eventCategoryLabel(item.status)}${item.detail ? ` · ${item.detail}` : ""}${item.department_name ? ` · for ${item.department_name}` : ""}`;
    case "status":
      return `${item.employee_name} — ${dayStatusLabel(item.title)}${item.detail ? `: ${item.detail}` : ""}`;
    default:
      return `${item.employee_name} — ${item.title}${item.day_portion !== "full" ? ` (${item.day_portion.toUpperCase()})` : ""}${item.status === "pending" ? " (pending)" : ""}`;
  }
}

function Chip({ item }: { item: CalendarItem }) {
  const strong = item.kind === "event" || item.kind === "holiday";
  return (
    <li
      title={fullText(item)}
      className={cn(
        "flex items-center gap-1 truncate rounded px-1.5 py-0.5 text-[11px] text-foreground",
        item.status === "pending" && "border border-dashed",
        strong && "font-semibold",
      )}
      style={{ background: `${item.color}22`, borderColor: item.color }}
    >
      <span className="size-1.5 shrink-0 rounded-full" style={{ background: item.color }} aria-hidden="true" />
      <span className="truncate">{chipText(item)}</span>
    </li>
  );
}

type Supabase = Awaited<ReturnType<typeof createClient>>;

async function legacyCalendar(supabase: Supabase, from: string, to: string): Promise<CalendarItem[]> {
  const [{ data: leave }, { data: holidays }] = await Promise.all([
    supabase.rpc("get_team_leave_calendar", { p_from: from, p_to: to }),
    supabase.from("holidays").select("id, holiday_date, name, holiday_type").gte("holiday_date", from).lte("holiday_date", to),
  ]);
  type LeaveRow = { leave_request_id: string; employee_id: string; employee_name: string; leave_type_name: string; color: string; start_date: string; end_date: string; day_portion: string; status: string };
  return [
    ...((leave ?? []) as LeaveRow[]).map((l) => ({
      kind: "leave" as const,
      item_id: l.leave_request_id,
      employee_id: l.employee_id,
      employee_name: l.employee_name,
      department_name: null,
      title: l.leave_type_name,
      detail: null,
      color: l.color,
      start_date: l.start_date,
      end_date: l.end_date,
      day_portion: l.day_portion,
      status: l.status,
      is_mine: false,
    })),
    ...(holidays ?? []).map((h) => ({
      kind: "holiday" as const,
      item_id: h.id as string,
      employee_id: null,
      employee_name: null,
      department_name: null,
      title: h.name as string,
      detail: h.holiday_type as string,
      color: "#7A4B00",
      start_date: h.holiday_date as string,
      end_date: h.holiday_date as string,
      day_portion: "full",
      status: null,
      is_mine: false,
    })),
  ];
}

export default async function CalendarPage({ searchParams }: PageProps<"/team/calendar">) {
  const session = await requireUser();
  const params = await searchParams;
  const today = todayManila();
  const monthParam = typeof params.month === "string" && /^\d{4}-\d{2}$/.test(params.month) ? params.month : today.slice(0, 7);
  const show = SHOW.some((s) => s.value === params.show) ? (params.show as (typeof SHOW)[number]["value"]) : "all";
  const department = typeof params.department === "string" && /^[0-9a-f-]{36}$/.test(params.department) ? params.department : "";

  const monthStart = startOfMonth(parseISO(`${monthParam}-01`));
  const monthEnd = endOfMonth(monthStart);
  const from = format(monthStart, "yyyy-MM-dd");
  const to = format(monthEnd, "yyyy-MM-dd");

  const supabase = await createClient();
  const [feed, options] = await Promise.all([
    supabase.rpc("get_company_calendar", { p_from: from, p_to: to, p_department_id: department || null }),
    getOrgOptions(),
  ]);
  // Until the company-calendar migration is applied, fall back to team leave + holidays
  // so the calendar never goes blank.
  const all = feed.error ? await legacyCalendar(supabase, from, to) : ((feed.data ?? []) as CalendarItem[]);
  const items = all
    .filter((i) => show === "all" || i.kind === show || (show === "event" && i.kind === "holiday"))
    .sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || (a.employee_name ?? a.title).localeCompare(b.employee_name ?? b.title));

  const days = eachDayOfInterval({ start: monthStart, end: monthEnd });
  const leadingBlanks = getISODay(monthStart) - 1;
  const query = (month: string) => {
    const q = new URLSearchParams({ month });
    if (show !== "all") q.set("show", show);
    if (department) q.set("department", department);
    return `/team/calendar?${q.toString()}`;
  };
  const itemsOn = (iso: string) => items.filter((i) => i.start_date <= iso && i.end_date >= iso);
  const agendaDays = days.map((d) => format(d, "yyyy-MM-dd")).filter((iso) => itemsOn(iso).length > 0);

  return (
    <>
      <PageHeader
        title="Calendar"
        description="Who is on leave, travelling or working elsewhere, plus company events and holidays. Pending leave has a dashed border."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link href="/me/status" className={buttonClass("secondary", "sm")}>
              Set my status
            </Link>
            {can(session, "calendar.manage") && (
              <Link href="/hr/events" className={buttonClass("secondary", "sm")}>
                Add event
              </Link>
            )}
          </div>
        }
      />

      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <form className="flex flex-wrap items-end gap-2" action="/team/calendar">
          <input type="hidden" name="month" value={monthParam} />
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Show
            <Select name="show" defaultValue={show} className="h-9 min-w-40">
              {SHOW.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </Select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
            Department
            <Select name="department" defaultValue={department} className="h-9 min-w-44">
              <option value="">All departments</option>
              {options.departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </Select>
          </label>
          <Button type="submit" variant="secondary" size="sm">
            Apply
          </Button>
        </form>
        <div className="flex items-center gap-2">
          <Link href={query(format(addMonths(monthStart, -1), "yyyy-MM"))} className={buttonClass("secondary", "sm")}>
            ← Prev
          </Link>
          <span className="min-w-32 text-center text-sm font-medium text-foreground">{format(monthStart, "MMMM yyyy")}</span>
          <Link href={query(format(addMonths(monthStart, 1), "yyyy-MM"))} className={buttonClass("secondary", "sm")}>
            Next →
          </Link>
        </div>
      </div>

      <ul className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted" aria-label="Legend">
        <li className="flex items-center gap-1.5"><span className="size-2 rounded-full bg-[#FABC05]" />Company event</li>
        <li className="flex items-center gap-1.5"><span className="size-2 rounded-full bg-[#7A4B00]" />Holiday</li>
        {DAY_STATUS_TYPES.filter((s) => s.value !== "other").map((s) => (
          <li key={s.value} className="flex items-center gap-1.5">
            <span
              className="size-2 rounded-full"
              style={{ background: { travel: "#0B7A1A", client_visit: "#0369a1", work_from_home: "#7c3aed", training: "#b45309" }[s.value] }}
            />
            {s.short}
          </li>
        ))}
        <li className="flex items-center gap-1.5"><span className="size-2 rounded-full bg-[#64748b]" />On leave (colour = leave type for your team)</li>
      </ul>

      <Card className="overflow-x-auto">
        <div className="grid min-w-[760px] grid-cols-7">
          {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
            <div key={d} className="border-b border-border px-2 py-2 text-xs font-semibold uppercase text-muted">
              {d}
            </div>
          ))}
          {Array.from({ length: leadingBlanks }).map((_, i) => (
            <div key={`blank-${i}`} className="min-h-32 border-b border-r border-border bg-surface-muted/50" />
          ))}
          {days.map((day) => {
            const iso = format(day, "yyyy-MM-dd");
            const dayItems = itemsOn(iso);
            const weekend = getISODay(day) > 5;
            const holiday = dayItems.some((i) => i.kind === "holiday");
            return (
              <div key={iso} className={cn("min-h-32 border-b border-r border-border p-1.5", (weekend || holiday) && "bg-surface-muted/60")}>
                <div className="mb-1 flex items-center justify-between">
                  <span
                    className={cn(
                      "flex h-6 w-6 items-center justify-center rounded-full text-xs",
                      iso === today ? "bg-brand font-semibold text-brand-foreground" : "text-muted",
                    )}
                  >
                    {format(day, "d")}
                  </span>
                </div>
                <ul className="flex flex-col gap-0.5">
                  {dayItems.slice(0, 5).map((item) => (
                    <Chip key={`${item.kind}-${item.item_id}`} item={item} />
                  ))}
                  {dayItems.length > 5 && (
                    <li>
                      <a href={`#day-${iso}`} className="text-[11px] font-medium text-brand-strong underline-offset-2 hover:underline">
                        +{dayItems.length - 5} more
                      </a>
                    </li>
                  )}
                </ul>
              </div>
            );
          })}
        </div>
      </Card>

      <Card className="mt-6">
        <CardHeader title="Day by day" description={`Everything on the calendar in ${format(monthStart, "MMMM yyyy")}.`} />
        {agendaDays.length === 0 ? (
          <p className="px-5 pb-5 text-sm text-muted">Nothing scheduled this month.</p>
        ) : (
          <ol className="divide-y divide-border">
            {agendaDays.map((iso) => (
              <li key={iso} id={`day-${iso}`} className={cn("grid gap-2 px-5 py-3 sm:grid-cols-[9rem_1fr]", iso === today && "bg-brand-soft/40")}>
                <p className="text-sm font-semibold text-foreground">
                  {format(parseISO(iso), "EEE d MMM")}
                  {iso === today && <span className="ml-2 text-xs font-medium text-brand-strong">Today</span>}
                </p>
                <ul className="flex flex-col gap-1">
                  {itemsOn(iso).map((item) => (
                    <li key={`${item.kind}-${item.item_id}`} className="flex items-start gap-2 text-sm text-foreground">
                      <span className="mt-1.5 size-2 shrink-0 rounded-full" style={{ background: item.color }} aria-hidden="true" />
                      <span>{fullText(item)}</span>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>
        )}
      </Card>
    </>
  );
}
