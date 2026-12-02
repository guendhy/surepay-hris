import type { Metadata } from "next";
import Link from "next/link";
import { revalidatePath } from "next/cache";
import { authorizeAction, requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { getOrgOptions } from "@/lib/data/options";
import { dbError, failure, formToObject, fromZod, success, type ActionState } from "@/lib/action";
import { companyEventSchema } from "@/lib/validations";
import { EVENT_CATEGORIES, eventCategoryLabel } from "@/lib/calendar";
import { formatDateRange, todayManila } from "@/lib/format";
import { ActionForm } from "@/components/ui/action-form";
import { Badge, Button, Card, CardBody, CardHeader, EmptyState, Field, Input, PageHeader, Select, Textarea, buttonClass } from "@/components/ui/primitives";

export const metadata: Metadata = { title: "Company events" };

async function createEvent(_prev: ActionState, formData: FormData): Promise<ActionState> {
  "use server";
  const auth = await authorizeAction("calendar.manage");
  if (!auth.ok) return failure(auth.message);
  const parsed = companyEventSchema.safeParse(formToObject(formData));
  if (!parsed.success) return fromZod(parsed.error);
  const v = parsed.data;
  const supabase = await createClient();
  const { error } = await supabase.from("company_events").insert({
    title: v.title.trim(),
    category: v.category,
    starts_on: v.starts_on,
    ends_on: v.ends_on,
    start_time: v.start_time ?? null,
    end_time: v.end_time ?? null,
    venue: v.venue?.trim() || null,
    description: v.description?.trim() || null,
    audience: v.audience,
    department_id: v.audience === "department" ? v.department_id ?? null : null,
    location_id: v.audience === "location" ? v.location_id ?? null : null,
    created_by: auth.session.userId,
  });
  if (error) return dbError(error, "Could not save the event. Events can span up to 31 days.");
  revalidatePath("/hr/events");
  revalidatePath("/team/calendar");
  return success("Event added to the calendar.");
}

async function removeEvent(formData: FormData) {
  "use server";
  const auth = await authorizeAction("calendar.manage");
  if (!auth.ok) return;
  const supabase = await createClient();
  await supabase.from("company_events").delete().eq("id", String(formData.get("id")));
  revalidatePath("/hr/events");
  revalidatePath("/team/calendar");
}

type EventRow = {
  id: string;
  title: string;
  category: string;
  starts_on: string;
  ends_on: string;
  start_time: string | null;
  end_time: string | null;
  venue: string | null;
  description: string | null;
  audience: string;
  departments: { name: string } | null;
  locations: { name: string } | null;
};

function timeLabel(t: string | null) {
  if (!t) return null;
  const [h, m] = t.split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

export default async function CompanyEventsPage() {
  await requirePermission("calendar.manage");
  const supabase = await createClient();
  const today = todayManila();
  const [{ data }, options] = await Promise.all([
    supabase
      .from("company_events")
      .select("id, title, category, starts_on, ends_on, start_time, end_time, venue, description, audience, departments(name), locations(name)")
      .gte("ends_on", today)
      .order("starts_on")
      .limit(100),
    getOrgOptions(),
  ]);
  const events = (data ?? []) as unknown as EventRow[];

  return (
    <>
      <PageHeader
        title="Company events"
        description="Christmas party, town halls, trainings and deadlines. Events appear on everyone's calendar (or one department's or location's)."
        actions={
          <Link href="/team/calendar" className={buttonClass("secondary", "sm")}>
            Open calendar
          </Link>
        }
      />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="flex flex-col gap-4 lg:col-span-2">
          {events.length === 0 ? (
            <Card>
              <EmptyState title="No upcoming events">Add one with the form.</EmptyState>
            </Card>
          ) : (
            events.map((e) => {
              const time = [timeLabel(e.start_time), timeLabel(e.end_time)].filter(Boolean).join("–");
              const audience =
                e.audience === "department" ? e.departments?.name ?? "One department" : e.audience === "location" ? e.locations?.name ?? "One location" : "Everyone";
              return (
                <Card key={e.id}>
                  <CardHeader
                    title={e.title}
                    description={[formatDateRange(e.starts_on, e.ends_on), time, e.venue].filter(Boolean).join(" · ")}
                    action={
                      <div className="flex items-center gap-2">
                        <Badge tone="warning">{eventCategoryLabel(e.category)}</Badge>
                        <Badge>{audience}</Badge>
                        <form action={removeEvent}>
                          <input type="hidden" name="id" value={e.id} />
                          <Button size="sm" variant="ghost" type="submit">
                            Delete
                          </Button>
                        </form>
                      </div>
                    }
                  />
                  {e.description && (
                    <CardBody>
                      <p className="whitespace-pre-line text-sm text-foreground">{e.description}</p>
                    </CardBody>
                  )}
                </Card>
              );
            })
          )}
        </div>
        <Card className="self-start">
          <CardHeader title="New event" />
          <CardBody>
            <ActionForm action={createEvent} submitLabel="Add to calendar" resetOnSuccess>
              <Field label="Title" htmlFor="title" name="title" required>
                <Input id="title" name="title" required maxLength={150} placeholder="e.g. Christmas party" />
              </Field>
              <Field label="Type" htmlFor="category" name="category">
                <Select id="category" name="category" defaultValue="event">
                  {EVENT_CATEGORIES.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="From" htmlFor="starts_on" name="starts_on" required>
                  <Input id="starts_on" name="starts_on" type="date" defaultValue={today} required />
                </Field>
                <Field label="Until" htmlFor="ends_on" name="ends_on" required>
                  <Input id="ends_on" name="ends_on" type="date" defaultValue={today} required />
                </Field>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Start time" htmlFor="start_time" name="start_time" hint="Optional">
                  <Input id="start_time" name="start_time" type="time" />
                </Field>
                <Field label="End time" htmlFor="end_time" name="end_time" hint="Optional">
                  <Input id="end_time" name="end_time" type="time" />
                </Field>
              </div>
              <Field label="Venue" htmlFor="venue" name="venue" hint="Optional">
                <Input id="venue" name="venue" maxLength={200} />
              </Field>
              <Field label="Details" htmlFor="description" name="description" hint="Optional: dress code, what to bring">
                <Textarea id="description" name="description" maxLength={2000} />
              </Field>
              <Field label="Who it is for" htmlFor="audience" name="audience">
                <Select id="audience" name="audience" defaultValue="all">
                  <option value="all">Everyone</option>
                  <option value="department">One department</option>
                  <option value="location">One location</option>
                </Select>
              </Field>
              <Field label="Department" htmlFor="department_id" name="department_id">
                <Select id="department_id" name="department_id" defaultValue="">
                  <option value="">—</option>
                  {options.departments.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Location" htmlFor="location_id" name="location_id">
                <Select id="location_id" name="location_id" defaultValue="">
                  <option value="">—</option>
                  {options.locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </Select>
              </Field>
            </ActionForm>
          </CardBody>
        </Card>
      </div>
    </>
  );
}
