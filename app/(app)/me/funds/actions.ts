"use server";

import { randomUUID } from "node:crypto";
import { after } from "next/server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { authorizeAction } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { encryptField, encryptionKeyStatus } from "@/lib/crypto";
import { dbError, failure, formToObject, fromZod, success, type ActionState } from "@/lib/action";
import { fundItemSchema, fundReleaseSchema, fundRequestSchema, safeFileName, validateUpload } from "@/lib/validations";
import { drainEmailOutbox } from "@/lib/email";
import { TRAVEL_EXPENSES } from "@/lib/funds";

type Item = { category: string; description?: string; amount: number };

/** Reads the amount rows from the form: fixed travel lines plus repeatable rows. */
function readItems(formData: FormData, type: "travel" | "general"): { items: Item[]; error?: string } {
  const raw: { category: string; description?: string; amount: string }[] = [];
  if (type === "travel") {
    for (const e of TRAVEL_EXPENSES) raw.push({ category: e.value, amount: String(formData.get(`amount_${e.value}`) ?? "") });
  }
  const descriptions = formData.getAll("row_description").map(String);
  const amounts = formData.getAll("row_amount").map(String);
  descriptions.forEach((description, i) =>
    raw.push({ category: type === "travel" ? "other" : "item", description: description.trim() || undefined, amount: amounts[i] ?? "" }),
  );

  const items: Item[] = [];
  for (const r of raw) {
    if (!r.amount.trim()) {
      if (r.description) return { items, error: `Enter an amount for “${r.description}”.` };
      continue;
    }
    const parsed = fundItemSchema.safeParse({ ...r, amount: r.amount.replace(/,/g, "") });
    if (!parsed.success) return { items, error: parsed.error.issues[0]?.message ?? "Check the amounts." };
    if ((r.category === "other" || r.category === "item") && !r.description) {
      return { items, error: type === "travel" ? "Specify what each “Other expense” is for." : "Describe each item." };
    }
    items.push({ ...parsed.data, amount: Math.round(parsed.data.amount * 100) / 100 });
  }
  if (items.length === 0) return { items, error: "Enter at least one amount." };
  return { items };
}

export async function submitFundRequest(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const auth = await authorizeAction();
  if (!auth.ok) return failure(auth.message);
  const employeeId = auth.session.employee?.id;
  if (!employeeId) return failure("Your login is not linked to an employee record. Ask HR.");

  const parsed = fundRequestSchema.safeParse(formToObject(formData));
  if (!parsed.success) return fromZod(parsed.error);
  const v = parsed.data;

  const { items, error: itemError } = readItems(formData, v.request_type);
  if (itemError) return failure(itemError, { items: [itemError] });

  let encrypted: string;
  try {
    encrypted = encryptField(v.account_number.replace(/\s+/g, ""));
  } catch {
    const status = encryptionKeyStatus();
    return failure(
      status === "invalid"
        ? "Bank details cannot be saved: the encryption key (FIELD_ENCRYPTION_KEY) on the server is not valid. It must be the 44-character value from .env.local, pasted without quotes. Ask the administrator."
        : "Bank details cannot be saved yet: the encryption key (FIELD_ENCRYPTION_KEY) is not set on the server. Ask the administrator to add it in Vercel and redeploy.",
    );
  }

  const supabase = await createClient();
  const file = formData.get("attachment") as File | null;
  const uploadError = validateUpload(file);
  if (uploadError) return failure(uploadError, { attachment: [uploadError] });
  let attachmentPath: string | null = null;
  if (file && file.size > 0) {
    attachmentPath = `${employeeId}/funds/${randomUUID()}-${safeFileName(file.name)}`;
    const { error } = await supabase.storage.from("employee-files").upload(attachmentPath, file, { contentType: file.type, upsert: false });
    if (error) return failure("The attachment could not be uploaded. Please try again.");
  }

  const accountDigits = v.account_number.replace(/[\s-]/g, "");
  const { data, error } = await supabase.rpc("submit_fund_request", {
    p_request: {
      request_type: v.request_type,
      purpose: v.purpose,
      destination: v.destination ?? null,
      departure_date: v.departure_date ?? null,
      return_date: v.return_date ?? null,
      mode_of_assignment: v.mode_of_assignment ?? null,
      category: v.category ?? null,
      payee: v.payee ?? null,
      billing_cycle: v.billing_cycle ?? null,
      needed_by: v.needed_by ?? null,
      account_name: v.account_name,
      bank_name: v.bank_name,
      account_number_encrypted: encrypted,
      account_number_last4: accountDigits.slice(-4),
      attachment_path: attachmentPath,
    },
    p_items: items,
  });
  if (error) {
    if (attachmentPath) await supabase.storage.from("employee-files").remove([attachmentPath]);
    return dbError(error, "Your request could not be submitted.");
  }

  after(() => drainEmailOutbox());
  revalidatePath("/me/funds");
  revalidatePath("/funds");
  redirect(`/funds/${data as string}?submitted=1`);
}

export async function decideFundRequest(_prev: ActionState, formData: FormData): Promise<ActionState> {
  // Whoever holds the current approval step may decide (checked in the database).
  const auth = await authorizeAction();
  if (!auth.ok) return failure(auth.message);
  const id = String(formData.get("id") ?? "");
  const decision = String(formData.get("decision") ?? "");
  const comment = String(formData.get("comment") ?? "").trim();
  if (decision !== "approved" && !comment) return failure("Add a comment to return or reject a request.", { comment: ["Required to return or reject."] });

  const supabase = await createClient();
  const { error } = await supabase.rpc("decide_fund_request", { p_id: id, p_decision: decision, p_comment: comment || null });
  if (error) return dbError(error, "The decision could not be saved.");
  after(() => drainEmailOutbox());
  revalidatePath(`/funds/${id}`);
  revalidatePath("/funds");
  revalidatePath("/team/approvals");
  return success(decision === "approved" ? "Approved. It moves to the next step, or to Accounting for release." : `Request ${decision}.`);
}

export async function releaseFundRequest(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const auth = await authorizeAction("fund.release");
  if (!auth.ok) return failure(auth.message);
  const raw = formToObject(formData);
  const parsed = fundReleaseSchema.safeParse({ ...raw, amount: raw.amount?.replace(/,/g, "") });
  if (!parsed.success) return fromZod(parsed.error);
  const v = parsed.data;

  const supabase = await createClient();
  const { error } = await supabase.rpc("release_fund_request", {
    p_id: v.id,
    p_amount: v.amount,
    p_method: v.release_method,
    p_reference: v.release_reference ?? null,
    p_release_date: v.release_date,
  });
  if (error) return dbError(error, "The release could not be saved.");
  after(() => drainEmailOutbox());
  revalidatePath(`/funds/${v.id}`);
  revalidatePath("/funds");
  return success("Marked as released. The requester has been notified.");
}

export async function acknowledgeFundReceipt(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const auth = await authorizeAction();
  if (!auth.ok) return failure(auth.message);
  if (formData.get("confirm") !== "on") return failure("Tick the acknowledgement first.", { confirm: ["Required."] });
  const id = String(formData.get("id") ?? "");
  const supabase = await createClient();
  const { error } = await supabase.rpc("acknowledge_fund_receipt", { p_id: id });
  if (error) return dbError(error, "Could not confirm receipt.");
  revalidatePath(`/funds/${id}`);
  revalidatePath("/me/funds");
  return success("Receipt confirmed.");
}

export async function cancelFundRequest(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const auth = await authorizeAction();
  if (!auth.ok) return failure(auth.message);
  const id = String(formData.get("id") ?? "");
  const supabase = await createClient();
  const { error } = await supabase.rpc("cancel_fund_request", { p_id: id });
  if (error) return dbError(error, "Could not cancel this request.");
  revalidatePath(`/funds/${id}`);
  revalidatePath("/me/funds");
  return success("Request cancelled.");
}
