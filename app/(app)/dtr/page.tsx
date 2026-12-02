import type { Metadata } from "next";
import { can, requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { getOrgOptions } from "@/lib/data/options";
import { todayManila } from "@/lib/format";
import { cutoff, minutesLabel, previousCutoff } from "@/lib/dtr";
import type { DirectoryEntry } from "@/lib/types";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Button, Card, CardBody, CardHeader, Field, Input, PageHeader, Select, StatusBadge, Table, Td, Th } from "@/components/ui/primitives";
import { PrintButton } from "@/components/ui/print-button";
import { DtrFields, type DtrRow } from "@/components/dtr/dtr-fields";
import { reviewDtr, saveDtr } from "../me/dtr/actions";

export const metadata: Metadata = { title: "DTR records" };

export default async function DtrRecordsPage({ searchParams }: PageProps<"/dtr">) {
  const session = await requirePermission("dtr.view_all");
  const isHr = can(session, "dtr.manage");
  const params = await searchParams;
  const prev = previousCutoff(todayManila());
  const month = typeof params.month === "string" && /^\d{4}-\d{2}$/.test(params.month) ? params.month : prev.month;
  const half = params.half === "1" || params.half === "2" ? params.half : prev.half;
  const department = typeof params.department === "string" && /^[0-9a-f-]{36}$/.test(params.department) ? params.department : "";
  const period = cutoff(month, half);

  const supabase = await createClient();
  const [{ data }, { data: people }, options] = await Promise.all([
    supabase.from("dtr_submissions").select("*").lte("period_start", period.end).gte("period_end", period.start).limit(1000),
    supabase.rpc("get_employee_directory"),
    getOrgOptions(),
  ]);
  const directory = ((people ?? []) as DirectoryEntry[]).filter((p) => !department || p.department_id === department);
  const byEmployee = new Map(((data ?? []) as DtrRow[]).map((d) => [d.employee_id, d]));
  const rows = directory
    .map((p) => ({ person: p, dtr: byEmployee.get(p.id) ?? null }))
    .sort((a, b) => a.person.last_name.localeCompare(b.person.last_name));
  const submitted = rows.filter((r) => r.dtr);
  const totals = submitted.reduce(
    (t, { dtr }) => ({
      days: t.days + Number(dtr!.days_worked),
      late: t.late + dtr!.late_minutes,
      ut: t.ut + dtr!.undertime_minutes,
      ot: t.ot + Number(dtr!.overtime_hours),
      abs: t.abs + Number(dtr!.absences),
    }),
    { days: 0, late: 0, ut: 0, ot: 0, abs: 0 },
  );
  const verified = submitted.filter((r) => r.dtr!.status === "verified").length;

  return (
    <>
      <PageHeader
        title="DTR records"
        description="Daily Time Records per cut-off, for checking before payroll funds are released. HR verifies; Accounting and the President / CEO review."
        actions={<PrintButton />}
      />

      <form className="mb-4 flex flex-wrap items-end gap-2 print:hidden" action="/dtr">
        <label className="flex flex-col gap-1 text-xs font-medium text-muted">
          Month
          <Input type="month" name="month" defaultValue={month} className="h-9" />
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-muted">
          Cut-off
          <Select name="half" defaultValue={half} className="h-9">
            <option value="1">1st–15th</option>
            <option value="2">16th–end</option>
          </Select>
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-muted">
          Department
          <Select name="department" defaultValue={department} className="h-9 min-w-44">
            <option value="">All departments</option>
            {options.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </Select>
        </label>
        <Button type="submit" variant="secondary" size="sm">Show</Button>
      </form>

      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Card className="px-5 py-4"><p className="text-sm text-muted">Cut-off</p><p className="text-lg font-bold">{period.label}</p></Card>
        <Card className="px-5 py-4"><p className="text-sm text-muted">Submitted</p><p className="text-lg font-bold">{submitted.length} of {rows.length}</p></Card>
        <Card className="px-5 py-4"><p className="text-sm text-muted">Verified by HR</p><p className="text-lg font-bold">{verified} of {submitted.length}</p></Card>
      </div>

      <div className={isHr ? "grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_340px]" : ""}>
        <Card>
          <Table>
            <thead>
              <tr>
                <Th>Employee</Th>
                <Th className="text-right">Days</Th>
                <Th className="text-right">Hours</Th>
                <Th className="text-right">Late</Th>
                <Th className="text-right">Undertime</Th>
                <Th className="text-right">OT</Th>
                <Th className="text-right">Absences</Th>
                <Th>Status</Th>
                <Th className="print:hidden">{isHr ? "Review" : "File"}</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ person, dtr }) => (
                <tr key={person.id}>
                  <Td>
                    <p className="font-medium">{person.last_name}, {person.first_name}</p>
                    <p className="text-xs text-muted">{person.department_name ?? "—"}</p>
                    {dtr?.remarks && <p className="text-xs text-muted">“{dtr.remarks}”</p>}
                  </Td>
                  {dtr ? (
                    <>
                      <Td className="text-right">{Number(dtr.days_worked)}</Td>
                      <Td className="text-right">{dtr.hours_worked ? Number(dtr.hours_worked) : "—"}</Td>
                      <Td className="whitespace-nowrap text-right">{minutesLabel(dtr.late_minutes)}</Td>
                      <Td className="whitespace-nowrap text-right">{minutesLabel(dtr.undertime_minutes)}</Td>
                      <Td className="text-right">{Number(dtr.overtime_hours)}h</Td>
                      <Td className="text-right">{Number(dtr.absences)}</Td>
                      <Td><StatusBadge status={dtr.status} /></Td>
                      <Td className="min-w-48 print:hidden">
                        {dtr.attachment_path && (
                          <a href={`/api/files?path=${encodeURIComponent(dtr.attachment_path)}`} target="_blank" rel="noreferrer" className="text-sm font-medium text-brand-strong hover:underline">
                            Open DTR file
                          </a>
                        )}
                        {isHr && dtr.status === "submitted" && (
                          <ActionForm action={reviewDtr} hideSubmit className="mt-2 gap-2">
                            <input type="hidden" name="id" value={dtr.id} />
                            <Input name="comment" aria-label="Comment (required to return)" placeholder="Comment (to return)" className="h-8 text-xs" />
                            <div className="flex gap-1.5">
                              <SubmitButton size="sm" name="decision" value="verified">Verify</SubmitButton>
                              <SubmitButton size="sm" variant="secondary" name="decision" value="returned">Return</SubmitButton>
                            </div>
                          </ActionForm>
                        )}
                      </Td>
                    </>
                  ) : (
                    <Td colSpan={8} className="text-sm text-muted">No DTR submitted</Td>
                  )}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <Td className="font-semibold">Total ({submitted.length})</Td>
                <Td className="text-right font-semibold">{totals.days}</Td>
                <Td />
                <Td className="whitespace-nowrap text-right font-semibold">{minutesLabel(totals.late)}</Td>
                <Td className="whitespace-nowrap text-right font-semibold">{minutesLabel(totals.ut)}</Td>
                <Td className="text-right font-semibold">{totals.ot}h</Td>
                <Td className="text-right font-semibold">{totals.abs}</Td>
                <Td colSpan={2} />
              </tr>
            </tfoot>
          </Table>
        </Card>

        {isHr && (
          <Card className="self-start print:hidden">
            <CardHeader title="Add a DTR for an employee" description="Saved as verified. Replaces any DTR for the same cut-off." />
            <CardBody>
              <ActionForm action={saveDtr} submitLabel="Save DTR" resetOnSuccess>
                <Field label="Employee" htmlFor="employee_id" name="employee_id" required>
                  <Select id="employee_id" name="employee_id" required defaultValue="">
                    <option value="" disabled>Choose an employee</option>
                    {directory.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}
                  </Select>
                </Field>
                <DtrFields start={period.start} end={period.end} />
              </ActionForm>
            </CardBody>
          </Card>
        )}
      </div>
    </>
  );
}
