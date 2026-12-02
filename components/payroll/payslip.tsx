import Image from "next/image";
import { format, parseISO } from "date-fns";
import { adjustmentLabel, type PayrollAdjustment, type PayrollLine, type PayrollTotals } from "@/lib/payroll";

export type PayslipRun = {
  run_no: string;
  period_start: string;
  period_end: string;
  pay_date: string;
  created_by_name: string | null;
  decided_by_name: string | null;
  released_by_name: string | null;
  release_reference: string | null;
};

const amount = (v: string | number | null | undefined) =>
  v === null || v === undefined || v === "" ? "" : Number(v).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** "July 1-15, 2026" / "July 16-31, 2026" */
function payPeriod(start: string, end: string) {
  const s = parseISO(start);
  const e = parseISO(end);
  return s.getMonth() === e.getMonth()
    ? `${format(s, "MMMM d")}-${format(e, "d, yyyy")}`
    : `${format(s, "MMMM d")} - ${format(e, "MMMM d, yyyy")}`;
}

const cell = "border border-[#5b5b5b] px-2 py-1 align-middle";

/**
 * Payslip laid out like SurePay's Excel payslip: header, employee details,
 * earnings beside deductions, gross / total deductions, net salary, signatures.
 */
export function Payslip({
  line,
  totals,
  adjustments,
  run,
}: {
  line: PayrollLine;
  totals: PayrollTotals | null;
  adjustments: PayrollAdjustment[];
  run: PayslipRun;
}) {
  const half = Number(run.period_start.slice(8, 10)) <= 15 ? "15th of the month" : "30th of the month";
  const earnings: { label: string; amount: string }[] = [
    { label: line.pay_type === "daily" ? `Basic pay (${Number(line.days_worked ?? 0)} days)` : half, amount: line.basic_pay },
    ...adjustments
      .filter((a) => a.kind === "addition")
      .map((a) => ({ label: a.code === "allowance" ? a.description ?? "Allowances" : `${adjustmentLabel(a.code)}${a.description ? ` – ${a.description}` : ""}`, amount: a.amount })),
  ];
  const deductions = adjustments
    .filter((a) => a.kind === "deduction")
    .map((a) => ({ label: `${adjustmentLabel(a.code).replace(" contribution", "")}${a.description && !a.is_auto ? ` – ${a.description}` : ""}`, amount: a.amount }));
  const rows = Math.max(6, earnings.length, deductions.length);

  return (
    <article className="mx-auto w-full max-w-[760px] bg-white p-4 text-[13px] leading-snug text-black sm:p-6 print:max-w-none print:p-0">
      <header className="flex items-end gap-4 border-b-2 border-[#5b5b5b] pb-2">
        <Image src="/surepay-logo.png" alt="SurePay" width={150} height={110} className="h-16 w-auto sm:h-20" priority />
        <div className="flex-1 text-center">
          <p className="text-xl font-extrabold tracking-wide sm:text-2xl">SUREPAY TECHNOLOGIES INC</p>
          <p className="text-lg font-bold sm:text-xl">PAY SLIP</p>
        </div>
      </header>

      <table className="mt-2 w-full border-collapse">
        <colgroup>
          <col className="w-[30%]" />
          <col className="w-[20%]" />
          <col className="w-[28%]" />
          <col className="w-[22%]" />
        </colgroup>
        <tbody>
          <tr>
            <td className={cell}>EMPLOYEE:</td>
            <td className={cell} colSpan={3}>{line.employee_name}</td>
          </tr>
          <tr>
            <td className={cell}>POSITION:</td>
            <td className={cell} colSpan={3}>{line.position_title ?? "—"}</td>
          </tr>
          <tr>
            <td className={cell}>Pay Period:</td>
            <td className={cell} colSpan={3}>{payPeriod(run.period_start, run.period_end)}</td>
          </tr>
          <tr className="text-center">
            <td className={cell}>Basic Salary</td>
            <td className={cell}>Amount</td>
            <td className={cell}>Deductions</td>
            <td className={cell}>Amount</td>
          </tr>
          {Array.from({ length: rows }).map((_, i) => (
            <tr key={i} className="h-7">
              <td className={cell}>{earnings[i]?.label ?? ""}</td>
              <td className={`${cell} text-right tabular-nums`}>{amount(earnings[i]?.amount)}</td>
              <td className={cell}>{deductions[i]?.label ?? ""}</td>
              <td className={`${cell} text-right tabular-nums`}>{amount(deductions[i]?.amount)}</td>
            </tr>
          ))}
          <tr>
            <td className={cell}>Gross Earnings</td>
            <td className={`${cell} text-right tabular-nums`}>{amount(totals?.gross_pay)}</td>
            <td className={cell}>Total Deductions</td>
            <td className={`${cell} text-right tabular-nums`}>{amount(totals?.deductions)}</td>
          </tr>
          <tr>
            <td className={`${cell} text-right font-semibold`} colSpan={2}>Net Salary</td>
            <td className={cell} />
            <td className={`${cell} text-right font-bold tabular-nums`}>{amount(totals?.net_pay)}</td>
          </tr>
        </tbody>
      </table>

      <div className="mt-6 grid grid-cols-2 gap-6">
        <div>
          <p>Prepared by:</p>
          <p className="mt-4 border-t border-black pt-1 text-center font-medium">{run.created_by_name ?? run.released_by_name ?? ""}</p>
          <p className="text-center">Acctg. Officer</p>
        </div>
        <div>
          <p>Noted by:</p>
          <p className="mt-4 border-t border-black pt-1 text-center font-bold">{run.decided_by_name ?? ""}</p>
          <p className="text-center">Pres. &amp; CEO</p>
        </div>
      </div>
      <div className="mt-6">
        <p>Received by:</p>
        <div className="mt-6 w-64 border-t border-black pt-1 text-center">Employee Signature</div>
      </div>
      <p className="mt-4 text-[11px] text-[#555]">
        {run.run_no} · Pay date {format(parseISO(run.pay_date), "MMMM d, yyyy")}
        {line.bank_name ? ` · Credited to ${line.bank_name} •••• ${line.bank_account_last4 ?? ""}` : ""}
        {run.release_reference ? ` · Ref ${run.release_reference}` : ""}
      </p>
    </article>
  );
}
