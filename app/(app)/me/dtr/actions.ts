"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { authorizeAction, can } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { dbError, failure, formToObject, fromZod, success, type ActionState } from "@/lib/action";
import { dtrSchema, safeFileName, validateUpload } from "@/lib/validations";

/** Submit (or re-submit) a DTR for one cut-off. HR (dtr.manage) may submit for anyone. */
export async function saveDtr(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const auth = await authorizeAction();
  if (!auth.ok) return failure(auth.message);
  const parsed = dtrSchema.safeParse(formToObject(formData));
  if (!parsed.success) return fromZod(parsed.error);
  const v = parsed.data;

  const own = auth.session.employee?.id;
  const employeeId = v.employee_id ?? own;
  if (!employeeId) return failure("Your login is not linked to an employee record. Ask HR.");
  if (employeeId !== own && !can(auth.session, "dtr.manage")) return failure("You can only submit your own DTR.");

  const supabase = await createClient();
  const file = formData.get("attachment") as File | null;
  const uploadError = validateUpload(file);
  if (uploadError) return failure(uploadError, { attachment: [uploadError] });
  let attachmentPath: string | undefined;
  if (file && file.size > 0) {
    attachmentPath = `${employeeId}/dtr/${randomUUID()}-${safeFileName(file.name)}`;
    const { error } = await supabase.storage.from("employee-files").upload(attachmentPath, file, { contentType: file.type, upsert: false });
    if (error) return failure("The DTR file could not be uploaded. Please try again.");
  }

  const { error } = await supabase.from("dtr_submissions").upsert(
    {
      employee_id: employeeId,
      period_start: v.period_start,
      period_end: v.period_end,
      days_worked: v.days_worked,
      hours_worked: v.hours_worked ?? null,
      late_minutes: v.late_minutes,
      undertime_minutes: v.undertime_minutes,
      overtime_hours: v.overtime_hours,
      absences: v.absences,
      remarks: v.remarks ?? null,
      ...(attachmentPath ? { attachment_path: attachmentPath } : {}),
      // HR adding on someone's behalf is verified at once; employees' entries wait for HR.
      status: employeeId !== own && can(auth.session, "dtr.manage") ? "verified" : "submitted",
    },
    { onConflict: "employee_id,period_start,period_end" },
  );
  if (error) {
    if (attachmentPath) await supabase.storage.from("employee-files").remove([attachmentPath]);
    return dbError(error, "This DTR could not be saved. A verified DTR can only be changed by HR.");
  }
  revalidatePath("/me/dtr");
  revalidatePath("/dtr");
  return success("DTR saved.");
}

export async function reviewDtr(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const auth = await authorizeAction("dtr.manage");
  if (!auth.ok) return failure(auth.message);
  const id = String(formData.get("id") ?? "");
  const decision = String(formData.get("decision") ?? "");
  const comment = String(formData.get("comment") ?? "").trim();
  if (!["verified", "returned"].includes(decision)) return failure("Unknown decision.");
  if (decision === "returned" && !comment) return failure("Add a comment to return a DTR.");
  const supabase = await createClient();
  const { error } = await supabase
    .from("dtr_submissions")
    .update({ status: decision, review_comment: comment || null })
    .eq("id", id);
  if (error) return dbError(error, "Could not update this DTR.");
  revalidatePath("/dtr");
  return success(decision === "verified" ? "Verified." : "Returned to the employee.");
}

export async function deleteDtr(formData: FormData) {
  const auth = await authorizeAction();
  if (!auth.ok) return;
  const supabase = await createClient();
  await supabase.from("dtr_submissions").delete().eq("id", String(formData.get("id")));
  revalidatePath("/me/dtr");
  revalidatePath("/dtr");
}
