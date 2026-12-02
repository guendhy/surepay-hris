import type { Metadata } from "next";
import Link from "next/link";
import { can, requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { formatDate, formatDateRange, todayManila } from "@/lib/format";
import { previousCutoff } from "@/lib/dtr";
import { peso } from "@/lib/funds";
import { PAYROLL_STATUS_LABELS, type PayrollRun } from "@/lib/payroll";
import { ActionForm } from "@/components/ui/action-form";
import { Card, CardBody, CardHeader, EmptyState, Field, Input, PageHeader, Select, StatusBadge, Table, Td, Textarea, Th } from "@/components/ui/primitives";
import { createPayrollRun } from "./actions";

export const metadata: Metadata = { title: "Payroll" };

export default async function PayrollPage() {
  const session = await requirePermission("payroll.view_all");
  const canPrepare = can(session, "payroll.manage");
  const supabase = await createClient();
  const today = todayManila();
  const prev = previousCutoff(today);

  const [{ data: runs }, { data: totals }] = await Promise.all([
    supabase.from("payroll_runs").select("*").order("period_start", { ascending: false }).limit(48),
    supabase.from("payroll_line_totals").select("run_id, net_pay, gross_pay"),
  ]);
  const sums = new Map<string, { net: number; gross: number; count: number }>();
  for (const t of totals ?? []) {
    const s = sums.get(t.run_id as string) ?? { net: 0, gross: 0, count: 0 };
    s.net += Number(t.net_pay);
    s.gross += Number(t.gross_pay);
    s.count += 1;
    sums.set(t.run_id as string, s);
  }
  const list = (runs ?? []) as PayrollRun[];

  return (
    <>
      <PageHeader
        title="Payroll"
        description="Semi-monthly payroll from each employee's contract salary and DTR. Accounting prepares and releases; the President / CEO approves."
      />
      <div className={canPrepare ? "grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_340px]" : ""}>
        <Card>
          <CardHeader title="Payroll runs" />
          {list.length === 0 ? (
            <EmptyState title="No payroll runs yet">{canPrepare ? "Create the first one with the form." : "Accounting creates payroll runs."}</EmptyState>
          ) : (
            <Table>
              <thead>
                <tr>
                  <Th>Run</Th>
                  <Th>Cut-off</Th>
                  <Th>Pay date</Th>
                  <Th className="text-right">Employees</Th>
                  <Th className="text-right">Gross</Th>
                  <Th className="text-right">Net pay</Th>
                  <Th>Status</Th>
                </tr>
              </thead>
              <tbody>
                {list.map((r) => {
                  const s = sums.get(r.id);
                  return (
                    <tr key={r.id}>
                      <Td>
                        <Link href={`/payroll/${r.id}`} className="font-semibold text-brand-strong hover:underline">{r.run_no}</Link>
                      </Td>
                      <Td className="whitespace-nowrap">{formatDateRange(r.period_start, r.period_end)}</Td>
                      <Td className="whitespace-nowrap">{formatDate(r.pay_date)}</Td>
                      <Td className="text-right">{s?.count ?? 0}</Td>
                      <Td className="whitespace-nowrap text-right">{peso(s?.gross ?? 0)}</Td>
                      <Td className="whitespace-nowrap text-right font-semibold">{peso(s?.net ?? 0)}</Td>
                      <Td><StatusBadge status={r.status === "pending_approval" ? "pending" : r.status} label={PAYROLL_STATUS_LABELS[r.status]} /></Td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          )}
        </Card>

        {canPrepare && (
          <Card className="self-start">
            <CardHeader title="New payroll run" description="Adds every active employee with a salary on file, using their DTR for the cut-off." />
            <CardBody>
              <ActionForm action={createPayrollRun} submitLabel="Create payroll run">
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Month" htmlFor="month" required>
                    <Input id="month" name="month" type="month" defaultValue={prev.month} required />
                  </Field>
                  <Field label="Cut-off" htmlFor="half" required>
                    <Select id="half" name="half" defaultValue={prev.half}>
                      <option value="1">1st–15th</option>
                      <option value="2">16th–end</option>
                    </Select>
                  </Field>
                </div>
                <Field label="Pay date" htmlFor="pay_date" required>
                  <Input id="pay_date" name="pay_date" type="date" defaultValue={today} required />
                </Field>
                <Field label="Notes" htmlFor="notes" hint="Optional">
                  <Textarea id="notes" name="notes" maxLength={1000} />
                </Field>
              </ActionForm>
              <p className="mt-4 text-xs text-muted">
                Salaries come from each employee&apos;s IDs &amp; pay → Compensation, encoded by HR. Employees without a salary on file are left out.
              </p>
            </CardBody>
          </Card>
        )}
      </div>
    </>
  );
}
