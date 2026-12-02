/** Labels for fund requests (form F-TVP-18A) and general fund requests. */

export const TRAVEL_EXPENSES = [
  { value: "transportation", label: "Transportation (airfare, bus, fuel, etc.)" },
  { value: "accommodation", label: "Accommodation" },
  { value: "meals", label: "Meals" },
  { value: "registration", label: "Registration / Event fees" },
  { value: "communication", label: "Communication expenses" },
] as const;

export const GENERAL_CATEGORIES = [
  { value: "subscription", label: "Subscription" },
  { value: "software", label: "Software / licence" },
  { value: "equipment", label: "Equipment" },
  { value: "supplies", label: "Office supplies" },
  { value: "services", label: "Services / professional fees" },
  { value: "other", label: "Other" },
] as const;

export const BILLING_CYCLES = [
  { value: "one_time", label: "One-time" },
  { value: "monthly", label: "Monthly" },
  { value: "quarterly", label: "Quarterly" },
  { value: "annual", label: "Annual" },
] as const;

export const RELEASE_METHODS = [
  { value: "bank_transfer", label: "Bank transfer" },
  { value: "cash", label: "Cash" },
  { value: "check", label: "Check" },
] as const;

export const FUND_STATUS_LABELS: Record<string, string> = {
  pending: "For CEO approval",
  approved: "For release",
  returned: "Returned",
  rejected: "Rejected",
  released: "Released",
  received: "Received",
  cancelled: "Cancelled",
};

export const TRAVEL_ACKNOWLEDGEMENT =
  "I acknowledge receipt of the above cash advance and confirm that it will be used solely for the stated official travel purpose. I commit to submit a complete Travel Liquidation Report with original receipts within five (5) working days after return.";

export const GENERAL_ACKNOWLEDGEMENT =
  "I acknowledge receipt of the above funds and confirm that they will be used solely for the stated purpose. I will submit the official receipt or invoice to Accounting.";

export function labelOf(list: readonly { value: string; label: string }[], value: string | null | undefined): string {
  return list.find((x) => x.value === value)?.label ?? (value ? value.replace(/_/g, " ") : "—");
}

export function expenseLabel(category: string, description: string | null): string {
  if (category === "other") return `Other: ${description ?? "—"}`;
  if (category === "item") return description ?? "Item";
  return labelOf(TRAVEL_EXPENSES, category);
}

export function peso(value: number | string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  return `PHP ${Number(value).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Shown on travel requests as "Travel assigned by (President)", as on form F-TVP-18A. */
export const PRESIDENT_NAME = "Atty. Arnold F. Caballero, MBA, REB, PMP";
