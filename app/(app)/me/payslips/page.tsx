import type { Metadata } from "next";
import Link from "next/link";
import { requireUser } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { formatDate, formatDateRange } from "@/lib/format";
import { peso } from "@/lib/funds";
import { Card, EmptyState, PageHeader, Table, Td, Th } from "@/components/ui/primitives";

export const metadata: Metadata = { title: "Payslips" };

type Row = {
  id: string;
  run_id: string;
  payroll_runs: { run_no: string; period_start: string; period_end: string; pay_date: string; status: string } | null;
};

export default async function PayslipsPage() {
  const session = await requireUser();
  const supabase = await createClient();
  const employeeId = session.employee?.id ?? "00000000-0000-0000-0000-000000000000";
  const [{ data }, { data: totals }] = await Promise.all([
    supabase
      .from("payroll_lines")
      .select("id, run_id, payroll_runs!inner(run_no, period_start, period_end, pay_date, status)")
      .eq("employee_id", employeeId)
      .eq("payroll_runs.status", "released"),
    supabase.from("payroll_line_totals").select("line_id, gross_pay, deductions, net_pay").eq("employee_id", employeeId),
  ]);
  const byLine = new Map((totals ?? []).map((t) => [t.line_id as string, t]));
  const rows = ((data ?? []) as unknown as Row[]).sort((a, b) => (b.payroll_runs?.period_start ?? "").localeCompare(a.payroll_runs?.period_start ?? ""));

  return (
    <>
      <PageHeader title="Payslips" description="Your pay for each released payroll cut-off." />
      <Card>
        {rows.length === 0 ? (
          <EmptyState title="No payslips yet">Payslips appear here once Accounting releases a payroll.</EmptyState>
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Cut-off</Th>
                <Th>Pay date</Th>
                <Th className="text-right">Gross</Th>
                <Th className="text-right">Deductions</Th>
                <Th className="text-right">Net pay</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const t = byLine.get(r.id);
                return (
                  <tr key={r.id}>
                    <Td>
                      <Link href={`/me/payslips/${r.id}`} className="font-semibold text-brand-strong hover:underline">
                        {r.payroll_runs ? formatDateRange(r.payroll_runs.period_start, r.payroll_runs.period_end) : "—"}
                      </Link>
                    </Td>
                    <Td>{formatDate(r.payroll_runs?.pay_date)}</Td>
                    <Td className="text-right">{peso(t?.gross_pay)}</Td>
                    <Td className="text-right">{peso(t?.deductions)}</Td>
                    <Td className="text-right font-semibold">{peso(t?.net_pay)}</Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
      </Card>
    </>
  );
}
