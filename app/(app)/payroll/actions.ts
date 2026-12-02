"use server";

import { after } from "next/server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { authorizeAction } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { dbError, failure, success, type ActionState } from "@/lib/action";
import { drainEmailOutbox } from "@/lib/email";
import { cutoff } from "@/lib/dtr";

const runSchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/, "Choose a month."),
  half: z.enum(["1", "2"]),
  pay_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the pay date."),
  notes: z.string().max(1000).optional(),
});

export async function createPayrollRun(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const auth = await authorizeAction("payroll.manage");
  if (!auth.ok) return failure(auth.message);
  const parsed = runSchema.safeParse({
    month: formData.get("month"),
    half: formData.get("half"),
    pay_date: formData.get("pay_date"),
    notes: (formData.get("notes") as string) || undefined,
  });
  if (!parsed.success) return failure(parsed.error.issues[0]?.message ?? "Check the form.");
  const period = cutoff(parsed.data.month, parsed.data.half);
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("create_payroll_run", {
    p_start: period.start,
    p_end: period.end,
    p_pay_date: parsed.data.pay_date,
    p_notes: parsed.data.notes ?? null,
  });
  if (error) return dbError(error, "The payroll run could not be created.");
  revalidatePath("/payroll");
  redirect(`/payroll/${data as string}`);
}

const adjustmentSchema = z.object({
  line_id: z.uuid(),
  kind: z.enum(["addition", "deduction"]),
  code: z.string().min(2).max(40),
  description: z.string().max(200).optional(),
  amount: z.coerce.number("Enter an amount.").positive("Must be more than zero.").max(10_000_000),
});

export async function addAdjustment(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const auth = await authorizeAction("payroll.manage");
  if (!auth.ok) return failure(auth.message);
  const [kind, code] = String(formData.get("type") ?? "").split(":");
  const parsed = adjustmentSchema.safeParse({
    line_id: formData.get("line_id"),
    kind,
    code,
    description: String(formData.get("description") ?? "").trim() || undefined,
    amount: String(formData.get("amount") ?? "").replace(/,/g, ""),
  });
  if (!parsed.success) return failure(parsed.error.issues[0]?.message ?? "Check the amount.");
  const supabase = await createClient();
  const { error } = await supabase.from("payroll_adjustments").insert({
    ...parsed.data,
    amount: Math.round(parsed.data.amount * 100) / 100,
    created_by: auth.session.userId,
  });
  if (error) return dbError(error, "Could not add it. The payroll may already be submitted.");
  revalidatePath(`/payroll/${formData.get("run_id")}`);
  return success("Added.");
}

export async function removeAdjustment(formData: FormData) {
  const auth = await authorizeAction("payroll.manage");
  if (!auth.ok) return;
  const supabase = await createClient();
  await supabase.from("payroll_adjustments").delete().eq("id", String(formData.get("id")));
  revalidatePath(`/payroll/${formData.get("run_id")}`);
}

async function runStep(
  permission: "payroll.manage" | "payroll.approve" | "payroll.release",
  fn: string,
  args: Record<string, unknown>,
  ok: string,
  runId: string,
): Promise<ActionState> {
  const auth = await authorizeAction(permission);
  if (!auth.ok) return failure(auth.message);
  const supabase = await createClient();
  const { error } = await supabase.rpc(fn, args);
  if (error) return dbError(error, "That step could not be completed.");
  after(() => drainEmailOutbox());
  revalidatePath(`/payroll/${runId}`);
  revalidatePath("/payroll");
  return success(ok);
}

export async function submitPayrollRun(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get("id"));
  return runStep("payroll.manage", "submit_payroll_run", { p_id: id }, "Submitted to the President / CEO.", id);
}

export async function decidePayrollRun(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get("id"));
  const decision = String(formData.get("decision"));
  const comment = String(formData.get("comment") ?? "").trim();
  if (decision === "returned" && !comment) return failure("Add a comment to return the payroll.");
  return runStep(
    "payroll.approve",
    "decide_payroll_run",
    { p_id: id, p_decision: decision, p_comment: comment || null },
    decision === "approved" ? "Approved. Accounting has been notified." : "Returned to Accounting.",
    id,
  );
}

export async function releasePayrollRun(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get("id"));
  const reference = String(formData.get("release_reference") ?? "").trim();
  const date = String(formData.get("release_date") ?? "");
  return runStep(
    "payroll.release",
    "release_payroll_run",
    { p_id: id, p_reference: reference || null, p_release_date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null },
    "Released. Employees can now see their payslips.",
    id,
  );
}

export async function cancelPayrollRun(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get("id"));
  return runStep("payroll.manage", "cancel_payroll_run", { p_id: id }, "Payroll run cancelled.", id);
}
