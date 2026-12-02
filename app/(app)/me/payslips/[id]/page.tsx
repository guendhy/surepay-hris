import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import type { PayrollAdjustment, PayrollLine, PayrollTotals } from "@/lib/payroll";
import { Card, PageHeader } from "@/components/ui/primitives";
import { PrintButton } from "@/components/ui/print-button";
import { Payslip, type PayslipRun } from "@/components/payroll/payslip";

export const metadata: Metadata = { title: "Payslip" };

export default async function PayslipPage({ params }: PageProps<"/me/payslips/[id]">) {
  await requireUser();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const supabase = await createClient();

  // RLS: own payslip of a released run, or payroll roles.
  const [{ data: line }, { data: total }, { data: adj }] = await Promise.all([
    supabase
      .from("payroll_lines")
      .select("*, payroll_runs(run_no, period_start, period_end, pay_date, created_by_name, decided_by_name, released_by_name, release_reference)")
      .eq("id", id)
      .maybeSingle(),
    supabase.from("payroll_line_totals").select("*").eq("line_id", id).maybeSingle(),
    supabase.from("payroll_adjustments").select("*").eq("line_id", id).order("kind").order("created_at"),
  ]);
  if (!line) notFound();
  const l = line as PayrollLine & { payroll_runs: PayslipRun | null };
  if (!l.payroll_runs) notFound();

  return (
    <>
      <PageHeader title="Payslip" breadcrumb={[{ href: "/me/payslips", label: "Payslips" }]} actions={<PrintButton />} />
      <Card className="overflow-x-auto print:border-0 print:shadow-none">
        <Payslip line={l} totals={total as PayrollTotals | null} adjustments={(adj ?? []) as PayrollAdjustment[]} run={l.payroll_runs} />
      </Card>
    </>
  );
}
