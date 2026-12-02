import { beforeAll, describe, expect, it } from "vitest";
import { createDb, createPerson, type Db } from "./harness";

let db: Db;
let emp: { employeeId: string; userId: string };
const people: Record<string, { employeeId: string; userId: string }> = {};
const aal2 = { aal: "aal2" as const };

beforeAll(async () => {
  db = await createDb();
  emp = await createPerson(db, { firstName: "Carlo", email: "carlo@x.test" });
  for (const [key, roles] of Object.entries({
    hrManager: ["hr_manager"],
    hrStaff: ["hr_staff"],
    accounting: ["accounting"],
    ceo: ["ceo"],
    superAdmin: ["super_admin"],
    payroll: ["payroll_officer"],
    finance: ["finance_approver"],
    auditor: ["auditor"],
    plain: [],
  })) {
    people[key] = await createPerson(db, { firstName: key, email: `${key.toLowerCase()}@x.test`, roles });
  }
  await db.query(
    `insert into public.employee_compensation (employee_id, pay_type, basic_salary, effective_date) values ($1, 'monthly', 30000, '2026-01-01')`,
    [emp.employeeId],
  );
});

const readNumbers = (userId: string, opts?: { aal: "aal2" }) =>
  db.as(
    userId,
    async () => ({
      bank: (await db.query<{ account_number: string }>("select account_number from public.employee_bank_accounts")).rows,
      ids: (await db.query<{ tin: string }>("select tin from public.employee_government_id_numbers")).rows,
    }),
    opts,
  );

describe("bank account and government ID numbers (no app encryption)", () => {
  it("HR saves the numbers; the masked last 4 digits are kept for everyone else", async () => {
    await db.as(people.hrManager.userId, () =>
      db.query("select public.set_employee_bank_account($1, 'BDO', '0012-3456-7890')", [emp.employeeId]), aal2);
    await db.as(people.hrStaff.userId, () =>
      db.query("select public.set_government_id_numbers($1, '123-456-789-000', '34-1234567-8', null, null)", [emp.employeeId]), aal2);

    const { rows: comp } = await db.query("select bank_account_last4, bank_account_enc from public.employee_compensation where employee_id = $1", [emp.employeeId]);
    expect(comp[0]).toEqual({ bank_account_last4: "7890", bank_account_enc: null });
    const { rows: ids } = await db.query("select tin_last4, sss_last4, philhealth_last4 from public.employee_government_ids where employee_id = $1", [emp.employeeId]);
    expect(ids[0]).toEqual({ tin_last4: "9000", sss_last4: "5678", philhealth_last4: null });
  });

  it("only HR, Accounting, the President / CEO and Super Admin (with MFA) can read full numbers", async () => {
    for (const key of ["hrManager", "hrStaff", "accounting", "ceo", "superAdmin"]) {
      const seen = await readNumbers(people[key].userId, aal2);
      expect(seen, key).toEqual({ bank: [{ account_number: "001234567890" }], ids: [{ tin: "123456789000" }] });
    }
    for (const key of ["payroll", "finance", "auditor", "plain"]) {
      expect(await readNumbers(people[key].userId, aal2), key).toEqual({ bank: [], ids: [] });
    }
    expect(await readNumbers(emp.userId)).toEqual({ bank: [], ids: [] }); // the employee sees the last 4 digits
    expect(await readNumbers(people.ceo.userId)).toEqual({ bank: [], ids: [] }); // no MFA session
  });

  it("only the existing manage permissions can change them, and never directly", async () => {
    await expect(
      db.as(people.accounting.userId, () => db.query("select public.set_employee_bank_account($1, 'BPI', '9999888877')", [emp.employeeId]), aal2),
    ).rejects.toThrow(/not allowed/);
    await expect(
      db.as(people.ceo.userId, () => db.query("select public.set_government_id_numbers($1, '111111111', null, null, null)", [emp.employeeId]), aal2),
    ).rejects.toThrow(/not allowed/);
    // Payroll can update the bank account (manage_compensation) even though it cannot read it back.
    await db.as(people.payroll.userId, () => db.query("select public.set_employee_bank_account($1, 'BPI', '5555666677')", [emp.employeeId]), aal2);
    expect((await readNumbers(people.hrManager.userId, aal2)).bank).toEqual([{ account_number: "5555666677" }]);
    await expect(
      db.as(people.hrManager.userId, () => db.query("update public.employee_bank_accounts set account_number = '1' returning 1"), aal2),
    ).resolves.toMatchObject({ rows: [] });
  });

  it("numbers are not copied into the audit log", async () => {
    const { rows } = await db.query(
      "select 1 from public.audit_log where table_name in ('employee_bank_accounts', 'employee_government_id_numbers') or coalesce(new_data::text, '') like '%123456789000%'",
    );
    expect(rows).toHaveLength(0);
  });
});
