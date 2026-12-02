"use server";

import { randomUUID } from "node:crypto";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { authorizeAction } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { dbError, failure, formToObject, fromZod, success, type ActionState } from "@/lib/action";
import { compensationSchema, employeeSchema, governmentIdsSchema, safeFileName, validateUpload } from "@/lib/validations";
import { authEmailsEnabled } from "@/lib/env";
import { createOneTimeLink } from "@/lib/auth/links";
import { appUrl } from "@/lib/app-url";

function employeePayload(formData: FormData) {
  const raw = formToObject(formData);
  return employeeSchema.safeParse({ ...raw, is_solo_parent: formData.get("is_solo_parent") === "on" });
}

function nullify<T extends Record<string, unknown>>(obj: T) {
  return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, v === undefined ? null : v]));
}

export async function createEmployee(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const auth = await authorizeAction("employee.manage");
  if (!auth.ok) return failure(auth.message);
  const parsed = employeePayload(formData);
  if (!parsed.success) return fromZod(parsed.error);

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("employees")
    .insert({ ...nullify(parsed.data), created_by: auth.session.userId })
    .select("id")
    .single();
  if (error) return dbError(error, "The employee could not be created.");
  revalidatePath("/hr/employees");
  redirect(`/hr/employees/${data.id}?created=1`);
}

export async function updateEmployee(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const auth = await authorizeAction("employee.manage");
  if (!auth.ok) return failure(auth.message);
  const id = z.uuid().safeParse(formData.get("id"));
  if (!id.success) return failure("Invalid employee.");
  const parsed = employeePayload(formData);
  if (!parsed.success) return fromZod(parsed.error);
  if (parsed.data.employment_status === "separated" && !parsed.data.separation_date) {
    return failure("Enter the separation date.", { separation_date: ["Required when separated."] });
  }

  const supabase = await createClient();
  const { error } = await supabase.from("employees").update(nullify(parsed.data)).eq("id", id.data);
  if (error) return dbError(error, "Changes could not be saved.");
  revalidatePath(`/hr/employees/${id.data}`);
  return success("Employee record saved.");
}

export async function saveGovernmentIds(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const auth = await authorizeAction("employee.manage_sensitive");
  if (!auth.ok) return failure(auth.message);
  const id = z.uuid().safeParse(formData.get("employee_id"));
  if (!id.success) return failure("Invalid employee.");

  const digits = (k: string) => {
    const v = String(formData.get(k) ?? "").replace(/\D/g, "");
    return v === "" ? undefined : v;
  };
  const parsed = governmentIdsSchema.safeParse({
    tin: digits("tin"),
    sss: digits("sss"),
    philhealth: digits("philhealth"),
    pagibig: digits("pagibig"),
  });
  if (!parsed.success) return fromZod(parsed.error);

  // Only fields that were filled in are replaced; blanks keep the stored value.
  const { tin, sss, philhealth, pagibig } = parsed.data;
  if (!tin && !sss && !philhealth && !pagibig) return failure("Enter at least one ID to update.");

  // Full numbers go to a table only HR, Accounting, the CEO and Super Admin can read.
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_government_id_numbers", {
    p_employee_id: id.data,
    p_tin: tin ?? null,
    p_sss: sss ?? null,
    p_philhealth: philhealth ?? null,
    p_pagibig: pagibig ?? null,
  });
  if (error) return dbError(error, "Government IDs could not be saved.");
  revalidatePath(`/hr/employees/${id.data}`);
  return success("Government IDs saved.");
}

export async function saveCompensation(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const auth = await authorizeAction("employee.manage_compensation");
  if (!auth.ok) return failure(auth.message);
  const id = z.uuid().safeParse(formData.get("employee_id"));
  if (!id.success) return failure("Invalid employee.");
  const parsed = compensationSchema.safeParse(formToObject(formData));
  if (!parsed.success) return fromZod(parsed.error);

  const account = parsed.data.bank_account?.replace(/\D/g, "");
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_employee_compensation", {
    p_employee_id: id.data,
    p_pay_type: parsed.data.pay_type,
    p_basic_salary: parsed.data.basic_salary,
    p_effective_date: parsed.data.effective_date,
    p_reason: parsed.data.reason,
    p_bank_name: parsed.data.bank_name ?? null,
    p_bank_account_enc: null,
    p_bank_account_last4: account ? account.slice(-4) : null,
    p_allowances: Number(parsed.data.allowance_monthly ?? 0) > 0 ? [{ name: "Allowances", amount: Number(parsed.data.allowance_monthly) }] : [],
  });
  if (error) return dbError(error, "Compensation could not be saved.");
  if (account) {
    // Full number in the restricted table (HR, Accounting, CEO and Super Admin can read it).
    const { error: bankError } = await supabase.rpc("set_employee_bank_account", {
      p_employee_id: id.data,
      p_bank_name: parsed.data.bank_name ?? null,
      p_account_number: account,
    });
    if (bankError) return dbError(bankError, "Salary saved, but the bank account could not be saved.");
  }
  revalidatePath(`/hr/employees/${id.data}`);
  return success("Compensation saved and added to salary history.");
}

export async function uploadDocument(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const auth = await authorizeAction("employee.manage");
  if (!auth.ok) return failure(auth.message);
  const id = z.uuid().safeParse(formData.get("employee_id"));
  if (!id.success) return failure("Invalid employee.");
  const meta = z
    .object({
      document_type: z.string().min(2).max(60),
      title: z.string().min(2).max(150),
      expires_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    })
    .safeParse(formToObject(formData));
  if (!meta.success) return fromZod(meta.error);

  const file = formData.get("file") as File | null;
  if (!file || file.size === 0) return failure("Choose a file.", { file: ["Required"] });
  const uploadError = validateUpload(file);
  if (uploadError) return failure(uploadError, { file: [uploadError] });

  const supabase = await createClient();
  const path = `${id.data}/documents/${randomUUID()}-${safeFileName(file.name)}`;
  const { error: upErr } = await supabase.storage.from("employee-files").upload(path, file, { contentType: file.type });
  if (upErr) return failure("Upload failed. Please try again.");

  const { error } = await supabase.from("employee_documents").insert({
    employee_id: id.data,
    document_type: meta.data.document_type,
    title: meta.data.title,
    expires_on: meta.data.expires_on ?? null,
    storage_path: path,
    file_name: file.name,
    mime_type: file.type,
    size_bytes: file.size,
    uploaded_by: auth.session.userId,
  });
  if (error) {
    await supabase.storage.from("employee-files").remove([path]);
    return dbError(error, "The document could not be saved.");
  }
  revalidatePath(`/hr/employees/${id.data}`);
  return success("Document uploaded.");
}

export async function archiveDocument(formData: FormData): Promise<void> {
  const auth = await authorizeAction("employee.manage");
  if (!auth.ok) return;
  const supabase = await createClient();
  const docId = String(formData.get("id"));
  const employeeId = String(formData.get("employee_id"));
  await supabase.from("employee_documents").update({ archived_at: new Date().toISOString() }).eq("id", docId);
  revalidatePath(`/hr/employees/${employeeId}`);
}

/**
 * Sends a Supabase Auth invite to the employee's work email. When they accept,
 * the database links the login to this 201 record (matching work email).
 */
export async function inviteEmployee(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const auth = await authorizeAction("employee.invite");
  if (!auth.ok) return failure(auth.message);
  const id = z.uuid().safeParse(formData.get("employee_id"));
  if (!id.success) return failure("Invalid employee.");

  const supabase = await createClient();
  const { data: emp } = await supabase.from("employees").select("work_email, user_id, first_name, last_name").eq("id", id.data).single();
  if (!emp) return failure("Employee not found.");
  if (emp.user_id) return failure("This employee already has a login.");

  const fullName = `${emp.first_name} ${emp.last_name}`;

  // Without SMTP, create a one-time link for HR to share instead of emailing.
  if (!authEmailsEnabled()) {
    const result = await createOneTimeLink("invite", emp.work_email, fullName);
    if ("error" in result) return failure(`The invite link could not be created: ${result.error}`);
    await supabase.rpc("log_event", { p_action: "admin.user_invite_link_created", p_context: { employee_id: id.data } });
    revalidatePath(`/hr/employees/${id.data}`);
    return { ...success(`Invite link created for ${emp.work_email}.`), link: result.link };
  }

  const admin = createAdminClient();
  const { error } = await admin.auth.admin.inviteUserByEmail(emp.work_email, {
    data: { full_name: fullName },
    redirectTo: `${await appUrl()}/auth/callback?next=/set-password`,
  });
  if (error) return failure(`The invitation could not be sent: ${error.message}`);
  await supabase.rpc("log_event", { p_action: "admin.user_invited", p_context: { employee_id: id.data } });
  revalidatePath(`/hr/employees/${id.data}`);
  return success(`Invitation sent to ${emp.work_email}.`);
}

/**
 * One-time password reset link for an employee who already has a login
 * (lost password, or an invite link that expired before it was used).
 * HR may create one only for accounts that have never signed in; for any
 * other account it takes a Super Admin (admin.users), so HR cannot quietly
 * take over an active account. The employee is notified either way.
 */
export async function createPasswordLink(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const auth = await authorizeAction("employee.invite");
  if (!auth.ok) return failure(auth.message);
  const id = z.uuid().safeParse(formData.get("employee_id"));
  if (!id.success) return failure("Invalid employee.");

  const supabase = await createClient();
  const { data: emp } = await supabase.from("employees").select("work_email, user_id").eq("id", id.data).single();
  if (!emp?.user_id) return failure("This employee has no login yet. Create an invite link instead.");
  if (emp.user_id === auth.session.userId) return failure("Use “Forgot password” or ask another administrator for your own account.");

  const admin = createAdminClient();
  const { data: authUser, error: lookupError } = await admin.auth.admin.getUserById(emp.user_id);
  if (lookupError || !authUser?.user) return failure("The login could not be found.");
  const hasSignedIn = Boolean(authUser.user.last_sign_in_at);
  if (hasSignedIn && !auth.session.permissions.includes("admin.users")) {
    return failure("This employee has signed in before. Ask IT (Super Admin) to create the reset link.");
  }

  const result = await createOneTimeLink("recovery", emp.work_email);
  if ("error" in result) return failure(`The reset link could not be created: ${result.error}`);

  await supabase.rpc("log_event", {
    p_action: "admin.password_link_created",
    p_context: { employee_id: id.data, account_had_signed_in: hasSignedIn },
  });
  await admin.from("notifications").insert({
    user_id: emp.user_id,
    title: "Password reset link created",
    body: "A password reset link was created for your account by HR/IT. If you did not ask for this, tell IT right away.",
    category: "security",
  });
  return { ...success("Password reset link created."), link: result.link };
}

export async function adjustBalance(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const auth = await authorizeAction("leave.adjust");
  if (!auth.ok) return failure(auth.message);
  const parsed = z
    .object({
      employee_id: z.uuid(),
      leave_type_id: z.uuid("Choose a leave type."),
      days: z.coerce.number().refine((n) => n !== 0 && Math.abs(n) <= 365, "Enter non-zero days (negative to deduct)."),
      entry_type: z.enum(["adjustment", "opening_balance"]),
      effective_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      reason: z.string().min(3, "Give a reason.").max(300),
    })
    .safeParse(formToObject(formData));
  if (!parsed.success) return fromZod(parsed.error);

  const supabase = await createClient();
  const { error } = await supabase.rpc("adjust_leave_balance", {
    p_employee_id: parsed.data.employee_id,
    p_leave_type_id: parsed.data.leave_type_id,
    p_days: parsed.data.days,
    p_reason: parsed.data.reason,
    p_entry_type: parsed.data.entry_type,
    p_effective_date: parsed.data.effective_date,
  });
  if (error) return dbError(error, "The adjustment could not be posted.");
  revalidatePath(`/hr/employees/${parsed.data.employee_id}`);
  return success("Balance adjusted.");
}
