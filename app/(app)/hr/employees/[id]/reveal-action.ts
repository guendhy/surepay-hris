"use server";

import { z } from "zod";
import { authorizeAction } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";

const FIELDS = ["tin", "sss", "philhealth", "pagibig", "bank"] as const;
export type RevealField = (typeof FIELDS)[number];

/**
 * Shows one full government ID or bank account number. Only HR, Accounting, the
 * President / CEO and Super Admin (employee.view_numbers, MFA) can read them —
 * the database enforces it. Every reveal is logged (without the number).
 */
export async function revealGovernmentId(employeeId: string, field: RevealField): Promise<{ value: string } | { error: string }> {
  const auth = await authorizeAction("employee.view_numbers");
  if (!auth.ok) return { error: auth.message };
  if (!z.uuid().safeParse(employeeId).success || !FIELDS.includes(field)) return { error: "Invalid request." };

  const supabase = await createClient();
  let value: string | null | undefined;
  if (field === "bank") {
    const { data } = await supabase.from("employee_bank_accounts").select("account_number").eq("employee_id", employeeId).maybeSingle();
    value = data?.account_number;
  } else {
    const { data } = await supabase.from("employee_government_id_numbers").select(field).eq("employee_id", employeeId).maybeSingle();
    value = (data as Record<string, string | null> | null)?.[field];
  }
  if (!value) return { error: "Not on file (or saved before full numbers were kept — re-enter it)." };

  await supabase.rpc("log_event", {
    p_action: field === "bank" ? "view.bank_account_revealed" : "view.government_id_revealed",
    p_context: { employee_id: employeeId, field },
  });
  return { value };
}
