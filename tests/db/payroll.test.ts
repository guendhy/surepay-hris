import { beforeAll, describe, expect, it } from "vitest";
import { createDb, createPerson, type Db } from "./harness";

let db: Db;
let carlo: { employeeId: string; userId: string };
let dana: { employeeId: string; userId: string };
let mark: { employeeId: string; userId: string };
let ceo: { employeeId: string; userId: string };
let acct: { employeeId: string; userId: string };
let runId: string;

const aal2 = { aal: "aal2" as const };

async function setSalary(employeeId: string, payType: "monthly" | "daily", amount: number) {
  await db.query(
    `insert into public.employee_compensation (employee_id, pay_type, basic_salary, effective_date) values ($1, $2::public.pay_type, $3, '2026-01-01')`,
    [employeeId, payType, amount],
  );
}

async function totals(employeeId: string) {
  const { rows } = await db.query<{ basic_pay: string; additions: string; deductions: string; net_pay: string }>(
    `select basic_pay::text, additions::text, deductions::text, net_pay::text from public.payroll_line_totals where run_id = $1 and employee_id = $2`,
    [runId, employeeId],
  );
  return rows[0];
}

beforeAll(async () => {
  db = await createDb();
  carlo = await createPerson(db, { firstName: "Carlo", email: "carlo@x.test" });
  dana = await createPerson(db, { firstName: "Dana", email: "dana@x.test" });
  mark = await createPerson(db, { firstName: "Mark", email: "mark@x.test" });
  ceo = await createPerson(db, { firstName: "Arnold", email: "arnold@x.test", roles: ["ceo"] });
  acct = await createPerson(db, { firstName: "Violeta", email: "violeta@x.test", roles: ["accounting"] });
  await setSalary(carlo.employeeId, "monthly", 26100); // daily = 26100 × 12 / 261 = 1200, hourly 150
  await setSalary(dana.employeeId, "daily", 800);
  // mark has no compensation → not in payroll
  await db.query(
    `insert into public.dtr_submissions (employee_id, period_start, period_end, days_worked, absences, late_minutes, undertime_minutes, overtime_hours, status)
     values ($1, '2026-12-01', '2026-12-15', 10, 1, 20, 10, 2, 'verified'),
            ($2, '2026-12-01', '2026-12-15', 9, 0, 0, 0, 0, 'submitted')`,
    [carlo.employeeId, dana.employeeId],
  );
});

describe("payroll", () => {
  it("Accounting creates a run with basic pay and DTR-based suggestions", async () => {
    runId = await db.as(
      acct.userId,
      async () => (await db.query<{ id: string }>("select public.create_payroll_run('2026-12-01', '2026-12-15', '2026-12-15') as id")).rows[0].id,
      aal2,
    );
    const { rows: lines } = await db.query("select employee_id from public.payroll_lines where run_id = $1", [runId]);
    expect(lines).toHaveLength(2); // only employees with compensation

    // Carlo: 26100/2 = 13050; absences 1×1200; late/UT 30 min × 2.50 = 75; OT 2 × 150 × 1.25 = 375
    expect(await totals(carlo.employeeId)).toEqual({ basic_pay: "13050.00", additions: "375.00", deductions: "1275.00", net_pay: "12150.00" });
    // Dana: 800 × 9 days
    expect(await totals(dana.employeeId)).toEqual({ basic_pay: "7200.00", additions: "0.00", deductions: "0.00", net_pay: "7200.00" });
  });

  it("one live run per cut-off", async () => {
    await expect(
      db.as(acct.userId, () => db.query("select public.create_payroll_run('2026-12-01', '2026-12-15', null)"), aal2),
    ).rejects.toThrow(/already exists/);
  });

  it("Accounting adds deductions and reimbursements while it is a draft", async () => {
    const { rows } = await db.query<{ id: string }>("select id from public.payroll_lines where run_id = $1 and employee_id = $2", [runId, carlo.employeeId]);
    await db.as(
      acct.userId,
      () =>
        db.query(
          `insert into public.payroll_adjustments (line_id, kind, code, amount) values
             ($1, 'deduction', 'sss', 750), ($1, 'deduction', 'philhealth', 326.25), ($1, 'deduction', 'pagibig', 100),
             ($1, 'addition', 'reimbursement', 1500)`,
          [rows[0].id],
        ),
      aal2,
    );
    expect((await totals(carlo.employeeId)).net_pay).toBe("12473.75");
    // An ordinary employee cannot touch payroll
    await expect(
      db.as(mark.userId, () => db.query(`insert into public.payroll_adjustments (line_id, kind, code, amount) values ($1, 'addition', 'bonus', 99999)`, [rows[0].id])),
    ).rejects.toThrow(/row-level security/);
  });

  it("submit → CEO approves → Accounting releases → employees see only their own payslip", async () => {
    // Nobody sees an unreleased payslip except payroll roles
    const seen = async (userId: string, opts?: { aal: "aal2" }) =>
      db.as(userId, async () => (await db.query("select id from public.payroll_lines")).rows.length, opts);
    expect(await seen(carlo.userId)).toBe(0);

    await expect(db.as(acct.userId, () => db.query("select public.decide_payroll_run($1, 'approved')", [runId]), aal2)).rejects.toThrow(/Not allowed/);
    await db.as(acct.userId, () => db.query("select public.submit_payroll_run($1)", [runId]), aal2);
    await expect(db.as(ceo.userId, () => db.query("select public.decide_payroll_run($1, 'returned', '')", [runId]), aal2)).rejects.toThrow(/comment/);
    await expect(db.as(ceo.userId, () => db.query("select public.decide_payroll_run($1, 'approved')", [runId]))).rejects.toThrow(/Not allowed/); // no MFA
    await db.as(ceo.userId, () => db.query("select public.decide_payroll_run($1, 'approved')", [runId]), aal2);

    // Locked after submission
    const { rows } = await db.query<{ id: string }>("select id from public.payroll_lines where run_id = $1 limit 1", [runId]);
    await expect(
      db.as(acct.userId, () => db.query(`insert into public.payroll_adjustments (line_id, kind, code, amount) values ($1, 'addition', 'bonus', 1)`, [rows[0].id]), aal2),
    ).rejects.toThrow(/row-level security/);

    await expect(db.as(ceo.userId, () => db.query("select public.release_payroll_run($1, 'x')", [runId]), aal2)).rejects.toThrow(/Not allowed/);
    await db.as(acct.userId, () => db.query("select public.release_payroll_run($1, 'BDO batch 1215', '2026-12-15')", [runId]), aal2);

    expect(await seen(carlo.userId)).toBe(1);
    expect(await seen(mark.userId)).toBe(0);
    expect(await seen(acct.userId, aal2)).toBe(2);
    const { rows: notes } = await db.query("select 1 from public.notifications where user_id = $1 and category = 'payroll'", [carlo.userId]);
    expect(notes).toHaveLength(1);
  });
});
