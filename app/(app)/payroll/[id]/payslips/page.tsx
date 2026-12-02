import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { formatDateRange } from "@/lib/format";
import type { PayrollAdjustment, PayrollLine, PayrollTotals } from "@/lib/payroll";
import { PageHeader } from "@/components/ui/primitives";
import { PrintButton } from "@/components/ui/print-button";
import { Payslip, type PayslipRun } from "@/components/payroll/payslip";

export const metadata: Metadata = { title: "Payslips" };

/** Every payslip of a run, one per printed page (like one Excel tab per employee). */
export default async function RunPayslipsPage({ params }: PageProps<"/payroll/[id]/payslips">) {
  await requirePermission("payroll.view_all");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const supabase = await createClient();
  const { data: run } = await supabase
    .from("payroll_runs")
    .select("id, run_no, period_start, period_end, pay_date, created_by_name, decided_by_name, released_by_name, release_reference")
    .eq("id", id)
    .maybeSingle();
  if (!run) notFound();
  const [{ data: lineData }, { data: totalData }] = await Promise.all([
    supabase.from("payroll_lines").select("*").eq("run_id", id).order("employee_name"),
    supabase.from("payroll_line_totals").select("*").eq("run_id", id),
  ]);
  const lines = (lineData ?? []) as PayrollLine[];
  const { data: adjData } = lines.length
    ? await supabase.from("payroll_adjustments").select("*").in("line_id", lines.map((l) => l.id)).order("kind").order("created_at")
    : { data: [] };
  const adjustments = (adjData ?? []) as PayrollAdjustment[];
  const totals = new Map(((totalData ?? []) as PayrollTotals[]).map((t) => [t.line_id, t]));

  return (
    <>
      <PageHeader
        title={`Payslips · ${run.run_no}`}
        description={`${formatDateRange(run.period_start, run.period_end)} · ${lines.length} employee(s). Each payslip prints on its own page.`}
        breadcrumb={[{ href: "/payroll", label: "Payroll" }, { href: `/payroll/${id}`, label: run.run_no }]}
        actions={<PrintButton label="Print all payslips" />}
      />
      <div className="flex flex-col gap-6 print:gap-0">
        {lines.map((l) => (
          <div key={l.id} className="rounded-[var(--radius-card)] border border-border bg-white print:break-after-page print:rounded-none print:border-0">
            <Payslip line={l} totals={totals.get(l.id) ?? null} adjustments={adjustments.filter((a) => a.line_id === l.id)} run={run as PayslipRun} />
          </div>
        ))}
      </div>
    </>
  );
}
