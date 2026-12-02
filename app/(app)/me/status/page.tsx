import type { Metadata } from "next";
import Link from "next/link";
import { revalidatePath } from "next/cache";
import { can, requireUser, getSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { dbError, failure, formToObject, fromZod, success, type ActionState } from "@/lib/action";
import { dayStatusSchema } from "@/lib/validations";
import { DAY_STATUS_TYPES, dayStatusLabel } from "@/lib/calendar";
import { formatDateRange, todayManila } from "@/lib/format";
import type { DirectoryEntry } from "@/lib/types";
import { ActionForm } from "@/components/ui/action-form";
import { Badge, Button, Card, CardBody, CardHeader, EmptyState, Field, Input, PageHeader, Select, Table, Td, Th, buttonClass } from "@/components/ui/primitives";

export const metadata: Metadata = { title: "My status" };

async function saveStatus(_prev: ActionState, formData: FormData): Promise<ActionState> {
  "use server";
  const session = await getSession();
  if (!session) return failure("Please sign in again.");
  const parsed = dayStatusSchema.safeParse(formToObject(formData));
  if (!parsed.success) return fromZod(parsed.error);
  const v = parsed.data;

  // HR may set a status for someone else; everyone else only for themselves.
  const forSomeoneElse = v.employee_id && v.employee_id !== session.employee?.id;
  if (forSomeoneElse && !can(session, "employee.manage")) return failure("You can only set your own status.");
  const employeeId = v.employee_id ?? session.employee?.id;
  if (!employeeId) return failure("Your login is not linked to an employee record yet. Ask HR.");

  const supabase = await createClient();
  const { error } = await supabase.from("employee_day_statuses").insert({
    employee_id: employeeId,
    status_type: v.status_type,
    starts_on: v.starts_on,
    ends_on: v.ends_on,
    destination: v.destination?.trim() || null,
    purpose: v.purpose?.trim() || null,
    created_by: session.userId,
  });
  if (error) return dbError(error, "Could not save. Check the dates (up to 3 months) and destination.");
  revalidatePath("/me/status");
  revalidatePath("/team/calendar");
  return success("Saved. Everyone can now see it on the calendar.");
}

async function removeStatus(formData: FormData) {
  "use server";
  const session = await getSession();
  if (!session) return;
  const supabase = await createClient();
  // RLS limits deletes to your own entries (or HR).
  await supabase.from("employee_day_statuses").delete().eq("id", String(formData.get("id")));
  revalidatePath("/me/status");
  revalidatePath("/team/calendar");
}

type StatusRow = {
  id: string;
  employee_id: string;
  status_type: string;
  starts_on: string;
  ends_on: string;
  destination: string | null;
  purpose: string | null;
};

export default async function MyStatusPage() {
  const session = await requireUser();
  const isHr = can(session, "employee.manage");
  const today = todayManila();
  const supabase = await createClient();

  let query = supabase
    .from("employee_day_statuses")
    .select("id, employee_id, status_type, starts_on, ends_on, destination, purpose")
    .gte("ends_on", today)
    .order("starts_on")
    .limit(100);
  if (!isHr) query = query.eq("employee_id", session.employee?.id ?? "00000000-0000-0000-0000-000000000000");

  const [{ data }, people] = await Promise.all([
    query,
    isHr ? supabase.rpc("get_employee_directory") : Promise.resolve({ data: [] }),
  ]);
  const rows = (data ?? []) as StatusRow[];
  const directory = (people.data ?? []) as DirectoryEntry[];
  const nameById = new Map(directory.map((p) => [p.id, p.full_name]));

  return (
    <>
      <PageHeader
        title="My status"
        description="Optional. Let everyone know when you are travelling, visiting a client, working from home or in training. It shows on the company calendar."
        actions={
          <Link href="/team/calendar" className={buttonClass("secondary", "sm")}>
            Open calendar
          </Link>
        }
      />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="self-start">
          <CardHeader title="Set a status" />
          <CardBody>
            {!session.employee && !isHr ? (
              <p className="text-sm text-muted">Your login is not linked to an employee record yet. Ask HR.</p>
            ) : (
              <ActionForm action={saveStatus} submitLabel="Save status" resetOnSuccess>
                {isHr && (
                  <Field label="For" htmlFor="employee_id" name="employee_id" hint="HR can set a status for any employee.">
                    <Select id="employee_id" name="employee_id" defaultValue={session.employee?.id ?? ""}>
                      {!session.employee && <option value="" disabled>Choose an employee</option>}
                      {directory.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.full_name}
                          {p.id === session.employee?.id ? " (me)" : ""}
                        </option>
                      ))}
                    </Select>
                  </Field>
                )}
                <Field label="Status" htmlFor="status_type" name="status_type" required>
                  <Select id="status_type" name="status_type" defaultValue="travel" required>
                    {DAY_STATUS_TYPES.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.label}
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
                <Field label="Destination" htmlFor="destination" name="destination" hint="Required for travel and client visits, e.g. Cebu City">
                  <Input id="destination" name="destination" maxLength={120} placeholder="City or client" />
                </Field>
                <Field label="Purpose" htmlFor="purpose" name="purpose" hint="Optional, e.g. Proposal presentation to a bank">
                  <Input id="purpose" name="purpose" maxLength={300} />
                </Field>
              </ActionForm>
            )}
          </CardBody>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader title={isHr ? "Current and upcoming statuses (everyone)" : "My current and upcoming statuses"} />
          {rows.length === 0 ? (
            <EmptyState title="Nothing set">Statuses you add appear here and on the calendar.</EmptyState>
          ) : (
            <Table>
              <thead>
                <tr>
                  {isHr && <Th>Employee</Th>}
                  <Th>Status</Th>
                  <Th>Dates</Th>
                  <Th>Where / why</Th>
                  <Th className="text-right">Actions</Th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    {isHr && <Td>{nameById.get(r.employee_id) ?? "—"}</Td>}
                    <Td>
                      <Badge tone={r.status_type === "travel" ? "brand" : "neutral"}>{dayStatusLabel(r.status_type, "short")}</Badge>
                    </Td>
                    <Td className="whitespace-nowrap">{formatDateRange(r.starts_on, r.ends_on)}</Td>
                    <Td className="text-muted">{[r.destination, r.purpose].filter(Boolean).join(" — ") || "—"}</Td>
                    <Td className="text-right">
                      <form action={removeStatus}>
                        <input type="hidden" name="id" value={r.id} />
                        <Button size="sm" variant="ghost" type="submit">
                          Remove
                        </Button>
                      </form>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
      </div>
    </>
  );
}
