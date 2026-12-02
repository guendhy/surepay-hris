import type { Metadata } from "next";
import { requireUser } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { formatDateRange, todayManila } from "@/lib/format";
import { cutoff, minutesLabel, previousCutoff } from "@/lib/dtr";
import { ActionForm } from "@/components/ui/action-form";
import { Button, Card, CardBody, CardHeader, EmptyState, PageHeader, StatusBadge, Table, Td, Th } from "@/components/ui/primitives";
import { DtrFields, type DtrRow } from "@/components/dtr/dtr-fields";
import { deleteDtr, saveDtr } from "./actions";

export const metadata: Metadata = { title: "My DTR" };

export default async function MyDtrPage() {
  const session = await requireUser();
  const supabase = await createClient();
  const prev = previousCutoff(todayManila());
  const period = cutoff(prev.month, prev.half);
  const { data } = session.employee
    ? await supabase.from("dtr_submissions").select("*").eq("employee_id", session.employee.id).order("period_start", { ascending: false }).limit(48)
    : { data: [] };
  const rows = (data ?? []) as DtrRow[];

  return (
    <>
      <PageHeader
        title="My DTR"
        description="Submit your Daily Time Record for each cut-off (1–15 and 16–end of month). HR verifies it; Accounting and the CEO use it when releasing payroll."
      />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="self-start">
          <CardHeader title="Submit a DTR" description={`Pre-filled with the last cut-off: ${period.label}`} />
          <CardBody>
            {session.employee ? (
              <ActionForm action={saveDtr} submitLabel="Submit DTR" resetOnSuccess>
                <DtrFields start={period.start} end={period.end} />
              </ActionForm>
            ) : (
              <p className="text-sm text-muted">Your login is not linked to an employee record yet. Ask HR.</p>
            )}
          </CardBody>
        </Card>
        <Card className="lg:col-span-2">
          <CardHeader title="My submissions" description="Submitting the same cut-off again replaces it, until HR verifies it." />
          {rows.length === 0 ? (
            <EmptyState title="No DTRs yet" />
          ) : (
            <Table>
              <thead>
                <tr>
                  <Th>Cut-off</Th>
                  <Th className="text-right">Days</Th>
                  <Th className="text-right">Late / UT</Th>
                  <Th className="text-right">OT</Th>
                  <Th>Status</Th>
                  <Th className="text-right">Actions</Th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <Td className="whitespace-nowrap">
                      {formatDateRange(r.period_start, r.period_end)}
                      {r.review_comment && <p className="text-xs text-danger">HR: {r.review_comment}</p>}
                    </Td>
                    <Td className="text-right">{Number(r.days_worked)}</Td>
                    <Td className="whitespace-nowrap text-right">{minutesLabel(r.late_minutes)} / {minutesLabel(r.undertime_minutes)}</Td>
                    <Td className="text-right">{Number(r.overtime_hours)}h</Td>
                    <Td><StatusBadge status={r.status} /></Td>
                    <Td className="whitespace-nowrap text-right">
                      {r.attachment_path && (
                        <a href={`/api/files?path=${encodeURIComponent(r.attachment_path)}`} target="_blank" rel="noreferrer" className="mr-2 text-sm font-medium text-brand-strong hover:underline">
                          File
                        </a>
                      )}
                      {r.status !== "verified" && (
                        <form action={deleteDtr} className="inline">
                          <input type="hidden" name="id" value={r.id} />
                          <Button size="sm" variant="ghost" type="submit">Delete</Button>
                        </form>
                      )}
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
