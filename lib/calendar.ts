/** Labels shared by the calendar, the status page and the events page. */

export const DAY_STATUS_TYPES = [
  { value: "travel", label: "On business travel", short: "Travel", needsDestination: true },
  { value: "client_visit", label: "Client visit / field work", short: "Client visit", needsDestination: true },
  { value: "work_from_home", label: "Working from home", short: "WFH", needsDestination: false },
  { value: "training", label: "Training / seminar", short: "Training", needsDestination: false },
  { value: "other", label: "Other", short: "Other", needsDestination: false },
] as const;

export const EVENT_CATEGORIES = [
  { value: "event", label: "Company event" },
  { value: "meeting", label: "Meeting / town hall" },
  { value: "training", label: "Training" },
  { value: "deadline", label: "Deadline" },
  { value: "other", label: "Other" },
] as const;

export function dayStatusLabel(value: string, form: "label" | "short" = "label"): string {
  return DAY_STATUS_TYPES.find((s) => s.value === value)?.[form] ?? value;
}

export function eventCategoryLabel(value: string | null): string {
  return EVENT_CATEGORIES.find((c) => c.value === value)?.label ?? "Event";
}

/** One row of public.get_company_calendar(). */
export type CalendarItem = {
  kind: "leave" | "status" | "event" | "holiday";
  item_id: string;
  employee_id: string | null;
  employee_name: string | null;
  department_name: string | null;
  title: string;
  detail: string | null;
  color: string;
  start_date: string;
  end_date: string;
  day_portion: string;
  status: string | null;
  is_mine: boolean;
};
