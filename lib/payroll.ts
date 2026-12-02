/** Labels for payroll runs, adjustments and payslips. */

export const ADDITION_CODES = [
  { value: "reimbursement", label: "Reimbursement" },
  { value: "allowance", label: "Allowance" },
  { value: "overtime", label: "Overtime" },
  { value: "holiday_pay", label: "Holiday pay" },
  { value: "night_differential", label: "Night differential" },
  { value: "bonus", label: "Bonus / incentive" },
  { value: "other_addition", label: "Other addition" },
] as const;

export const DEDUCTION_CODES = [
  { value: "sss", label: "SSS contribution" },
  { value: "philhealth", label: "PhilHealth contribution" },
  { value: "pagibig", label: "Pag-IBIG contribution" },
  { value: "withholding_tax", label: "Withholding tax" },
  { value: "absences", label: "Absences" },
  { value: "late_undertime", label: "Late / undertime" },
  { value: "loan", label: "Loan payment" },
  { value: "cash_advance", label: "Cash advance" },
  { value: "other_deduction", label: "Other deduction" },
] as const;

export const PAYROLL_STATUS_LABELS: Record<string, string> = {
  draft: "Draft",
  pending_approval: "For CEO approval",
  approved: "For release",
  returned: "Returned",
  released: "Released",
  cancelled: "Cancelled",
};

export function adjustmentLabel(code: string): string {
  return [...ADDITION_CODES, ...DEDUCTION_CODES].find((c) => c.value === code)?.label ?? code;
}

export type PayrollLine = {
  id: string;
  run_id: string;
  employee_id: string;
  employee_name: string;
  department_name: string | null;
  position_title: string | null;
  pay_type: "monthly" | "daily";
  rate: string;
  daily_rate: string;
  hourly_rate: string;
  basic_pay: string;
  has_dtr: boolean;
  dtr_verified: boolean;
  days_worked: string | null;
  absences: string | null;
  late_minutes: number | null;
  undertime_minutes: number | null;
  overtime_hours: string | null;
  bank_name: string | null;
  bank_account_last4: string | null;
};

export type PayrollAdjustment = {
  id: string;
  line_id: string;
  kind: "addition" | "deduction";
  code: string;
  description: string | null;
  amount: string;
  is_auto: boolean;
};

export type PayrollTotals = { line_id: string; basic_pay: string; additions: string; deductions: string; gross_pay: string; net_pay: string };

export type PayrollRun = {
  id: string;
  run_no: string;
  period_start: string;
  period_end: string;
  pay_date: string;
  status: string;
  notes: string | null;
  created_by_name: string | null;
  submitted_at: string | null;
  decided_by_name: string | null;
  decided_at: string | null;
  decision_comment: string | null;
  released_by_name: string | null;
  released_at: string | null;
  release_reference: string | null;
};
