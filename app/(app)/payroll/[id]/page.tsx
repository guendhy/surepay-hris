import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { can, requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { formatDate, formatDateRange, formatDateTime, todayManila } from "@/lib/format";
import { minutesLabel } from "@/lib/dtr";
import { peso } from "@/lib/funds";
import {
  ADDITION_CODES,
  DEDUCTION_CODES,
  PAYROLL_STATUS_LABELS,
  adjustmentLabel,
  type PayrollAdjustment,
  type PayrollLine,
  type PayrollRun,
  type PayrollTotals,
} from "@/lib/payroll";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Alert, Button, Card, Field, Input, PageHeader, Select, StatusBadge, Textarea } from "@/components/ui/primitives";
import { PrintButton } from "@/components/ui/print-button";
import { addAdjustment, cancelPayrollRun, decidePayrollRun, releasePayrollRun, removeAdjustment, submitPayrollRun } from "../actions";

export const metadata: Metadata = { title: "Payroll run" };

export default async function PayrollRunPage({ params }: PageProps<"/payroll/[id]">) {
  const session = await requirePermission("payroll.view_all");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();

  const supabase = await createClient();
  const { data: run } = await supabase.from("payroll_runs").select("*").eq("id", id).maybeSingle();
  if (!run) notFound();
  const r = run as PayrollRun;
  const [{ data: lineData }, { data: totalData }] = await Promise.all([
    supabase.from("payroll_lines").select("*").eq("run_id", id).order("employee_name"),
    supabase.from("payroll_line_totals").select("*").eq("run_id", id),
  ]);
  const lines = (lineData ?? []) as PayrollLine[];
  const lineIds = lines.map((l) => l.id);
  const { data: adjData } = lineIds.length
    ? await supabase.from("payroll_adjustments").select("*").in("line_id", lineIds).order("created_at")
    : { data: [] };
  const adjustments = (adjData ?? []) as PayrollAdjustment[];
  const totals = new Map(((totalData ?? []) as PayrollTotals[]).map((t) => [t.line_id, t]));

  const editable = can(session, "payroll.manage") && (r.status === "draft" || r.status === "returned");
  const sum = (key: keyof Omit<PayrollTotals, "line_id">) => lines.reduce((s, l) => s + Number(totals.get(l.id)?.[key] ?? 0), 0);
  const missingDtr = lines.filter((l) => !l.has_dtr).length;
  const negative = lines.filter((l) => Number(totals.get(l.id)?.net_pay ?? 0) < 0).length;

  return (
    <>
      <PageHeader
        title={`Payroll ${r.run_no}`}
        description={`Cut-off ${formatDateRange(r.period_start, r.period_end)} · pay date ${formatDate(r.pay_date)}`}
        breadcrumb={[{ href: "/payroll", label: "Payroll" }]}
        actions={
          <div className="flex items-center gap-2">
            <StatusBadge status={r.status === "pending_approval" ? "pending" : r.status} label={PAYROLL_STATUS_LABELS[r.status]} />
            <PrintButton />
          </div>
        }
      />

      {r.status === "returned" && r.decision_comment && (
        <Alert tone="warning" title="Returned by the President / CEO">{r.decision_comment}</Alert>
      )}
      {(missingDtr > 0 || negative > 0) && (
        <Alert tone="warning" title="Check before submitting">
          {missingDtr > 0 && `${missingDtr} employee(s) have no DTR for this cut-off (daily-rated employees get no basic pay without one). `}
          {negative > 0 && `${negative} employee(s) have a negative net pay.`}
        </Alert>
      )}

      <div className="my-4 grid gap-3 sm:grid-cols-4">
        <Card className="px-5 py-4"><p className="text-sm text-muted">Employees</p><p className="text-lg font-bold">{lines.length}</p></Card>
        <Card className="px-5 py-4"><p className="text-sm text-muted">Gross pay</p><p className="text-lg font-bold">{peso(sum("gross_pay"))}</p></Card>
        <Card className="px-5 py-4"><p className="text-sm text-muted">Deductions</p><p className="text-lg font-bold">{peso(sum("deductions"))}</p></Card>
        <Card className="px-5 py-4"><p className="text-sm text-muted">Net pay to release</p><p className="text-lg font-bold text-brand-strong">{peso(sum("net_pay"))}</p></Card>
      </div>

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
        <Card className="overflow-hidden">
          <div className="hidden grid-cols-[minmax(0,1.6fr)_repeat(4,minmax(0,1fr))] gap-2 border-b border-border bg-surface-subtle px-4 py-2.5 text-xs font-semibold text-muted md:grid">
            <span>Employee</span><span className="text-right">Basic</span><span className="text-right">Additions</span><span className="text-right">Deductions</span><span className="text-right">Net pay</span>
          </div>
          {lines.length === 0 && <p className="p-5 text-sm text-muted">No employees with a salary on file.</p>}
          {lines.map((l) => {
            const t = totals.get(l.id);
            const mine = adjustments.filter((a) => a.line_id === l.id);
            return (
              <details key={l.id} className="group border-b border-border last:border-b-0">
                <summary className="grid cursor-pointer list-none gap-2 px-4 py-3 hover:bg-surface-subtle md:grid-cols-[minmax(0,1.6fr)_repeat(4,minmax(0,1fr))]">
                  <span>
                    <span className="font-medium">{l.employee_name}</span>
                    <span className="block text-xs text-muted">
                      {l.department_name ?? "—"} · {l.pay_type === "monthly" ? `${peso(l.rate)}/month` : `${peso(l.rate)}/day`}
                      {!l.has_dtr && <span className="ml-1 font-semibold text-danger">· no DTR</span>}
                      {l.has_dtr && !l.dtr_verified && <span className="ml-1 text-warning">· DTR not verified</span>}
                    </span>
                  </span>
                  <span className="text-right text-sm"><span className="text-xs text-muted md:hidden">Basic </span>{peso(l.basic_pay)}</span>
                  <span className="text-right text-sm text-success"><span className="text-xs text-muted md:hidden">Additions </span>{peso(t?.additions)}</span>
                  <span className="text-right text-sm text-danger"><span className="text-xs text-muted md:hidden">Deductions </span>{peso(t?.deductions)}</span>
                  <span className="text-right text-sm font-bold"><span className="text-xs font-normal text-muted md:hidden">Net </span>{peso(t?.net_pay)}</span>
                </summary>
                <div className="grid gap-4 bg-surface-subtle px-4 py-4 lg:grid-cols-2">
                  <div className="text-sm">
                    <p className="mb-1 font-semibold">DTR for the cut-off</p>
                    {l.has_dtr ? (
                      <p className="text-muted">
                        {Number(l.days_worked)} days worked · {Number(l.absences)} absent · late {minutesLabel(l.late_minutes ?? 0)} · undertime {minutesLabel(l.undertime_minutes ?? 0)} · OT {Number(l.overtime_hours)}h
                      </p>
                    ) : (
                      <p className="text-danger">No DTR submitted.</p>
                    )}
                    <p className="mt-1 text-xs text-muted">Daily rate {peso(l.daily_rate)} · hourly {peso(l.hourly_rate)}</p>
                    <p className="mt-3 mb-1 font-semibold">Adjustments</p>
                    {mine.length === 0 ? (
                      <p className="text-muted">None.</p>
                    ) : (
                      <ul className="flex flex-col gap-1">
                        {mine.map((a) => (
                          <li key={a.id} className="flex items-center justify-between gap-2">
                            <span>
                              <span className={a.kind === "addition" ? "text-success" : "text-danger"}>{a.kind === "addition" ? "+" : "−"}</span>{" "}
                              {adjustmentLabel(a.code)}
                              {a.description && <span className="text-muted"> · {a.description}</span>}
                              {a.is_auto && <span className="ml-1 text-xs text-muted">(from DTR/contract)</span>}
                            </span>
                            <span className="flex items-center gap-1 whitespace-nowrap">
                              {peso(a.amount)}
                              {editable && (
                                <form action={removeAdjustment}>
                                  <input type="hidden" name="id" value={a.id} />
                                  <input type="hidden" name="run_id" value={r.id} />
                                  <Button size="sm" variant="ghost" type="submit" aria-label={`Remove ${adjustmentLabel(a.code)}`}>×</Button>
                                </form>
                              )}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                    {l.bank_name && <p className="mt-3 text-xs text-muted">Payroll account: {l.bank_name} •••• {l.bank_account_last4}</p>}
                  </div>
                  {editable && (
                    <ActionForm action={addAdjustment} submitLabel="Add" resetOnSuccess className="gap-3">
                      <input type="hidden" name="line_id" value={l.id} />
                      <input type="hidden" name="run_id" value={r.id} />
                      <Field label="Type" htmlFor={`type-${l.id}`}>
                        <Select id={`type-${l.id}`} name="type" defaultValue="deduction:sss">
                          <optgroup label="Deductions">
                            {DEDUCTION_CODES.map((c) => <option key={c.value} value={`deduction:${c.value}`}>{c.label}</option>)}
                          </optgroup>
                          <optgroup label="Additions">
                            {ADDITION_CODES.map((c) => <option key={c.value} value={`addition:${c.value}`}>{c.label}</option>)}
                          </optgroup>
                        </Select>
                      </Field>
                      <div className="grid grid-cols-[1fr_130px] gap-2">
                        <Field label="Note" htmlFor={`desc-${l.id}`}>
                          <Input id={`desc-${l.id}`} name="description" maxLength={200} placeholder="e.g. Taxi receipts, Dec 3" />
                        </Field>
                        <Field label="Amount" htmlFor={`amt-${l.id}`}>
                          <Input id={`amt-${l.id}`} name="amount" inputMode="decimal" required placeholder="0.00" className="text-right" />
                        </Field>
                      </div>
                    </ActionForm>
                  )}
                </div>
              </details>
            );
          })}
        </Card>

        <div className="flex flex-col gap-4 print:hidden xl:sticky xl:top-20">
          <Card className="p-5 text-sm">
            <h2 className="mb-2 text-[17px] font-bold">Progress</h2>
            <ol className="flex flex-col gap-1.5">
              <li>Prepared by <b>{r.created_by_name ?? "—"}</b>{r.submitted_at && <span className="text-muted"> · submitted {formatDateTime(r.submitted_at)}</span>}</li>
              <li>Approved by (President / CEO) <b>{r.decided_by_name ?? "—"}</b>{r.decided_at && <span className="text-muted"> · {formatDateTime(r.decided_at)}</span>}</li>
              <li>Released by (Accounting) <b>{r.released_by_name ?? "—"}</b>{r.released_at && <span className="text-muted"> · {formatDate(r.released_at)}{r.release_reference ? ` · Ref ${r.release_reference}` : ""}</span>}</li>
            </ol>
            {r.notes && <p className="mt-3 text-muted">Notes: {r.notes}</p>}
          </Card>

          {editable && (
            <Card className="p-5">
              <h2 className="mb-2 text-[17px] font-bold">Ready?</h2>
              <p className="mb-3 text-sm text-muted">Open each employee to add SSS, PhilHealth, Pag-IBIG, tax, loans or reimbursements. Then submit for approval.</p>
              <ActionForm action={submitPayrollRun} submitLabel="Submit to President / CEO">
                <input type="hidden" name="id" value={r.id} />
              </ActionForm>
              <div className="mt-3">
                <ActionForm action={cancelPayrollRun} submitLabel="Cancel this run" submitVariant="secondary" confirm="Cancel this payroll run? You can create a new one for the same cut-off.">
                  <input type="hidden" name="id" value={r.id} />
                </ActionForm>
              </div>
            </Card>
          )}

          {r.status === "pending_approval" && can(session, "payroll.approve") && (
            <Card className="p-5">
              <h2 className="mb-3 text-[17px] font-bold">Your decision</h2>
              <ActionForm action={decidePayrollRun} hideSubmit>
                <input type="hidden" name="id" value={r.id} />
                <Field label="Comment" htmlFor="comment" hint="Required to return">
                  <Textarea id="comment" name="comment" maxLength={1000} />
                </Field>
                <div className="flex flex-wrap gap-2">
                  <SubmitButton name="decision" value="approved">Approve payroll</SubmitButton>
                  <SubmitButton name="decision" value="returned" variant="secondary">Return to Accounting</SubmitButton>
                </div>
              </ActionForm>
            </Card>
          )}
          {r.status === "pending_approval" && !can(session, "payroll.approve") && (
            <Card className="p-5 text-sm text-muted">Waiting for the President / CEO to approve.</Card>
          )}

          {r.status === "approved" && can(session, "payroll.release") && (
            <Card className="p-5">
              <h2 className="mb-3 text-[17px] font-bold">Release payroll</h2>
              <p className="mb-3 text-sm text-muted">Release {peso(sum("net_pay"))} to {lines.length} employee(s), then record it here. Employees are notified and can open their payslips.</p>
              <ActionForm action={releasePayrollRun} submitLabel="Mark as released">
                <input type="hidden" name="id" value={r.id} />
                <Field label="Reference no." htmlFor="release_reference" hint="Bank batch or voucher no.">
                  <Input id="release_reference" name="release_reference" maxLength={100} />
                </Field>
                <Field label="Release date" htmlFor="release_date" required>
                  <Input id="release_date" name="release_date" type="date" defaultValue={todayManila()} required />
                </Field>
              </ActionForm>
            </Card>
          )}
          {r.status === "approved" && !can(session, "payroll.release") && (
            <Card className="p-5 text-sm text-muted">Approved. Waiting for Accounting to release.</Card>
          )}
          <Link href={`/payroll/${r.id}/payslips`} className="text-sm font-medium text-brand-strong hover:underline">View / print all payslips →</Link>
          <Link href="/dtr" className="text-sm font-medium text-brand-strong hover:underline">Open DTR records →</Link>
        </div>
      </div>
    </>
  );
}
