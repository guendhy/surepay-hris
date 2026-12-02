import { beforeAll, describe, expect, it } from "vitest";
import { createDb, createPerson, type Db } from "./harness";

let db: Db;
let carlo: { employeeId: string; userId: string };
let ceo: { employeeId: string; userId: string };
let acct: { employeeId: string; userId: string };
let hr: { employeeId: string; userId: string };
let mark: { employeeId: string; userId: string };

const travel = {
  request_type: "travel",
  purpose: "Proposal presentation to a bank",
  destination: "Cebu City",
  departure_date: "2026-12-09",
  return_date: "2026-12-11",
  mode_of_assignment: "viber",
  account_name: "Carlo Test",
  bank_name: "BDO",
  account_number: "0012-3456-4321",
};
const travelItems = [
  { category: "transportation", amount: 6500 },
  { category: "accommodation", amount: 7200 },
  { category: "meals", amount: 1500 },
  { category: "other", description: "Printing of proposal", amount: 300.5 },
];

async function submit(userId: string, request: object = travel, items: object[] = travelItems): Promise<string> {
  return db.as(userId, async () => {
    const { rows } = await db.query<{ id: string }>("select public.submit_fund_request($1::jsonb, $2::jsonb) as id", [
      JSON.stringify(request),
      JSON.stringify(items),
    ]);
    return rows[0].id;
  });
}

async function status(id: string) {
  const { rows } = await db.query<{ status: string; control_no: string; total_amount: string; liquidation_due: string | null }>(
    "select status, control_no, total_amount::text, liquidation_due::text from public.fund_requests where id = $1",
    [id],
  );
  return rows[0];
}

const aal2 = { aal: "aal2" as const };

beforeAll(async () => {
  db = await createDb();
  carlo = await createPerson(db, { firstName: "Carlo", email: "carlo@x.test" });
  mark = await createPerson(db, { firstName: "Mark", email: "mark@x.test" });
  ceo = await createPerson(db, { firstName: "Arnold", email: "arnold@x.test", roles: ["ceo"] });
  acct = await createPerson(db, { firstName: "Ana", email: "ana@x.test", roles: ["accounting"] });
  hr = await createPerson(db, { firstName: "Mika", email: "mika@x.test", roles: ["hr_staff"] });
});

describe("fund requests", () => {
  it("submit → CEO approves → Accounting releases → requester confirms receipt", async () => {
    const id = await submit(carlo.userId);
    const created = await status(id);
    expect(created.control_no).toMatch(/^TFR-\d{4}-00001$/);
    expect(created.total_amount).toBe("15500.50");
    expect(created.status).toBe("pending");

    const { rows: notes } = await db.query("select 1 from public.notifications where user_id = $1", [ceo.userId]);
    expect(notes).toHaveLength(1);

    // Accounting cannot release before the CEO approves.
    await expect(
      db.as(acct.userId, () => db.query("select public.release_fund_request($1, 15500.50, 'bank_transfer', 'REF1', null)", [id]), aal2),
    ).rejects.toThrow(/Only approved/);

    await db.as(ceo.userId, () => db.query("select public.decide_fund_request($1, 'approved', null)", [id]), aal2);
    expect((await status(id)).status).toBe("approved");

    await db.as(acct.userId, () => db.query("select public.release_fund_request($1, 15000, 'bank_transfer', 'BDO-778', '2026-12-08')", [id]), aal2);
    const released = await status(id);
    expect(released.status).toBe("released");
    expect(released.liquidation_due).toBe("2026-12-18"); // 5 working days after Fri 11 Dec

    await db.as(carlo.userId, () => db.query("select public.acknowledge_fund_receipt($1)", [id]));
    expect((await status(id)).status).toBe("received");
  });

  it("approving and releasing need the role and a verified MFA session", async () => {
    const id = await submit(carlo.userId);
    await expect(db.as(mark.userId, () => db.query("select public.decide_fund_request($1, 'approved', null)", [id]), aal2)).rejects.toThrow(/Not allowed/);
    await expect(db.as(ceo.userId, () => db.query("select public.decide_fund_request($1, 'approved', null)", [id]))).rejects.toThrow(/Not allowed/);
    await expect(db.as(acct.userId, () => db.query("select public.decide_fund_request($1, 'approved', null)", [id]), aal2)).rejects.toThrow(/Not allowed/);
  });

  it("return and reject need a comment; the requester can cancel a returned request", async () => {
    const id = await submit(carlo.userId);
    await expect(db.as(ceo.userId, () => db.query("select public.decide_fund_request($1, 'returned', '')", [id]), aal2)).rejects.toThrow(/reason|comment/);
    await db.as(ceo.userId, () => db.query("select public.decide_fund_request($1, 'returned', 'Attach the event invitation')", [id]), aal2);
    await expect(db.as(mark.userId, () => db.query("select public.cancel_fund_request($1)", [id]))).rejects.toThrow(/Only your own/);
    await db.as(carlo.userId, () => db.query("select public.cancel_fund_request($1)", [id]));
    expect((await status(id)).status).toBe("cancelled");
  });

  it("the CEO's own request is never assigned to the CEO", async () => {
    // Default flow = President / CEO; the requester is skipped and nobody else can approve here.
    await expect(submit(ceo.userId, { ...travel, account_name: "Arnold Test" })).rejects.toThrow(/No approver/);
  });

  it("a custom flow: Accounting review → President / CEO approval → Accounting release", async () => {
    await db.query("update public.approval_flows set is_active = false where request_type = 'fund'");
    const { rows: f } = await db.query<{ id: string }>(
      "insert into public.approval_flows (name, request_type) values ('Accounting then CEO', 'fund') returning id",
    );
    await db.query(
      `insert into public.approval_flow_steps (flow_id, step_order, approver_kind, role_code, escalate_after_days, label)
       values ($1, 1, 'role', 'accounting', 0, 'Accounting review'), ($1, 2, 'role', 'ceo', 0, 'President / CEO approval')`,
      [f[0].id],
    );
    const id = await submit(carlo.userId);
    // The CEO cannot act before Accounting has reviewed it.
    await expect(
      db.as(ceo.userId, () => db.query("select public.decide_fund_request($1, 'approved', null)", [id]), aal2),
    ).rejects.toThrow(/Not allowed/);
    await db.as(acct.userId, () => db.query("select public.decide_fund_request($1, 'approved', 'Amounts checked')", [id]), aal2);
    expect((await status(id)).status).toBe("pending");
    await db.as(ceo.userId, () => db.query("select public.decide_fund_request($1, 'approved', null)", [id]), aal2);
    expect((await status(id)).status).toBe("approved");

    const { rows: req } = await db.query<{ approval_request_id: string; decided_by_name: string }>(
      "select approval_request_id, decided_by_name from public.fund_requests where id = $1",
      [id],
    );
    expect(req[0].decided_by_name).toBe("Arnold Test");
    const trail = await db.as(carlo.userId, async () =>
      (await db.query<{ step_label: string; status: string }>("select step_label, status from public.get_approval_trail($1)", [req[0].approval_request_id])).rows,
    );
    expect(trail.map((t) => [t.step_label, t.status])).toEqual([
      ["Accounting review", "approved"],
      ["President / CEO approval", "approved"],
    ]);

    await db.as(acct.userId, () => db.query("select public.release_fund_request($1, 15500.50, 'bank_transfer', 'REF2', null)", [id]), aal2);
    expect((await status(id)).status).toBe("released");
    // Restore the default flow for the remaining tests.
    await db.query("update public.approval_flows set is_active = (name <> 'Accounting then CEO') where request_type = 'fund'");
  });

  it("general requests (e.g. a subscription) get FR numbers and need a category", async () => {
    const general = {
      request_type: "general",
      purpose: "Annual design tool subscription",
      category: "subscription",
      payee: "Figma",
      billing_cycle: "annual",
      account_name: "Figma Inc.",
      bank_name: "Card",
      account_number: "4111222233339999",
    };
    const id = await submit(carlo.userId, general, [{ category: "item", description: "Professional plan, 3 seats", amount: 54000 }]);
    expect((await status(id)).control_no).toMatch(/^FR-\d{4}-00001$/);
    await expect(submit(carlo.userId, { ...general, category: null }, [{ category: "item", amount: 1 }])).rejects.toThrow(/check/);
  });

  it("requesters see only their own requests; CEO, Accounting and auditors see all", async () => {
    const count = async (userId: string) =>
      db.as(userId, async () => (await db.query("select id from public.fund_requests")).rows.length, aal2);
    expect(await count(mark.userId)).toBe(0);
    expect(await count(carlo.userId)).toBeGreaterThan(0);
    expect(await count(acct.userId)).toBe(await count(ceo.userId));
  });

  it("only the President / CEO and Accounting (with MFA) can read the full account number", async () => {
    const id = await submit(carlo.userId);
    const { rows } = await db.query<{ account_number_last4: string; account_number_encrypted: string | null }>(
      "select account_number_last4, account_number_encrypted from public.fund_requests where id = $1",
      [id],
    );
    expect(rows[0]).toEqual({ account_number_last4: "4321", account_number_encrypted: null });

    const read = (userId: string, opts?: { aal: "aal2" }) =>
      db.as(userId, async () => (await db.query<{ account_number: string }>("select account_number from public.fund_request_accounts where fund_request_id = $1", [id])).rows, opts);
    expect(await read(ceo.userId, aal2)).toEqual([{ account_number: "001234564321" }]);
    expect(await read(acct.userId, aal2)).toEqual([{ account_number: "001234564321" }]);
    expect(await read(ceo.userId)).toEqual([]); // no MFA session
    expect(await read(carlo.userId)).toEqual([]); // the requester sees the last 4 only
    expect(await read(hr.userId, aal2)).toEqual([]);
    expect(await read(mark.userId)).toEqual([]);
    // Nobody can write it directly.
    await expect(
      db.as(acct.userId, () => db.query("update public.fund_request_accounts set account_number = '9999' where fund_request_id = $1 returning 1", [id]), aal2),
    ).resolves.toMatchObject({ rows: [] });
    // Not copied into the audit log.
    const { rows: audit } = await db.query("select 1 from public.audit_log where table_name = 'fund_request_accounts'");
    expect(audit).toHaveLength(0);
  });

  it("nobody writes fund requests directly", async () => {
    await expect(
      db.as(carlo.userId, () => db.query("update public.fund_requests set status = 'approved' returning id")),
    ).resolves.toMatchObject({ rows: [] });
  });
});

describe("DTR", () => {
  const insertDtr = (userId: string, employeeId: string, status = "verified") =>
    db.as(userId, async () => {
      const { rows } = await db.query<{ id: string; status: string }>(
        `insert into public.dtr_submissions (employee_id, period_start, period_end, days_worked, late_minutes, status)
         values ($1, '2026-12-01', '2026-12-15', 11, 25, $2) returning id, status`,
        [employeeId, status],
      );
      return rows[0];
    });

  it("an employee submits their own DTR and cannot mark it verified", async () => {
    const row = await insertDtr(carlo.userId, carlo.employeeId);
    expect(row.status).toBe("submitted");
  });

  it("an employee cannot add a DTR for someone else; HR can, and HR verifies", async () => {
    await expect(insertDtr(carlo.userId, mark.employeeId)).rejects.toThrow(/row-level security/);
    const row = await insertDtr(hr.userId, mark.employeeId, "submitted");
    await db.as(hr.userId, () => db.query("update public.dtr_submissions set status = 'verified' where id = $1", [row.id]));
    const { rows } = await db.query<{ status: string; verified_by: string }>("select status, verified_by from public.dtr_submissions where id = $1", [row.id]);
    expect(rows[0]).toEqual({ status: "verified", verified_by: hr.userId });
  });

  it("Accounting and the CEO see every DTR; other employees do not", async () => {
    const seen = async (userId: string) => db.as(userId, async () => (await db.query("select id from public.dtr_submissions")).rows.length);
    expect(await seen(acct.userId)).toBe(2);
    expect(await seen(ceo.userId)).toBe(2);
    expect(await seen(mark.userId)).toBe(1);
  });

  it("a verified DTR is locked for the employee", async () => {
    await expect(
      db.as(mark.userId, () => db.query("update public.dtr_submissions set days_worked = 15 where employee_id = $1", [mark.employeeId])),
    ).rejects.toThrow(/only be changed by HR/);
  });
});
