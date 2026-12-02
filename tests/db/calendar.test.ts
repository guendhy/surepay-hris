import { beforeAll, describe, expect, it } from "vitest";
import { createDb, createDepartment, createPerson, leaveTypeId, type Db } from "./harness";

let db: Db;
let eng: string;
let ops: string;
let carlo: { employeeId: string; userId: string };
let nico: { employeeId: string; userId: string };
let mark: { employeeId: string; userId: string };
let hr: { employeeId: string; userId: string };

type Item = { kind: string; employee_name: string | null; title: string; detail: string | null; status: string | null };

async function calendar(userId: string, from = "2026-12-01", to = "2026-12-31", dept: string | null = null): Promise<Item[]> {
  return db.as(userId, async () => {
    const { rows } = await db.query<Item>("select * from public.get_company_calendar($1, $2, $3)", [from, to, dept]);
    return rows;
  });
}

async function addLeave(employeeId: string, code: string, start: string, end: string, status: string, no: string) {
  await db.query(
    `insert into public.leave_requests (request_no, employee_id, leave_type_id, start_date, end_date, days, status)
     values ($1, $2, $3, $4, $5, 1, $6::public.leave_status)`,
    [no, employeeId, await leaveTypeId(db, code), start, end, status],
  );
}

beforeAll(async () => {
  db = await createDb();
  eng = await createDepartment(db, "ENG");
  ops = await createDepartment(db, "OPS");
  carlo = await createPerson(db, { firstName: "Carlo", email: "carlo@x.test", departmentId: eng, sex: "male" });
  nico = await createPerson(db, { firstName: "Nico", email: "nico@x.test", departmentId: eng, sex: "male" });
  mark = await createPerson(db, { firstName: "Mark", email: "mark@x.test", departmentId: ops, sex: "male" });
  hr = await createPerson(db, { firstName: "Mika", email: "mika@x.test", roles: ["hr_staff"] });
});

describe("day statuses", () => {
  it("an employee can set their own travel status and everyone sees it", async () => {
    await db.as(carlo.userId, () =>
      db.query(
        `insert into public.employee_day_statuses (employee_id, status_type, starts_on, ends_on, destination, purpose)
         values ($1, 'travel', '2026-12-09', '2026-12-10', 'Cebu City', 'Proposal presentation')`,
        [carlo.employeeId],
      ),
    );
    const seenByOps = await calendar(mark.userId);
    const travel = seenByOps.find((i) => i.kind === "status");
    expect(travel).toMatchObject({ employee_name: "Carlo Test", title: "travel", detail: "Cebu City — Proposal presentation" });
  });

  it("travel needs a destination", async () => {
    await expect(
      db.as(nico.userId, () =>
        db.query(
          `insert into public.employee_day_statuses (employee_id, status_type, starts_on, ends_on) values ($1, 'travel', '2026-12-09', '2026-12-09')`,
          [nico.employeeId],
        ),
      ),
    ).rejects.toThrow(/check/);
  });

  it("an employee cannot set a status for someone else, but HR can", async () => {
    const insertFor = (userId: string) =>
      db.as(userId, () =>
        db.query(
          `insert into public.employee_day_statuses (employee_id, status_type, starts_on, ends_on) values ($1, 'work_from_home', '2026-12-11', '2026-12-11')`,
          [nico.employeeId],
        ),
      );
    await expect(insertFor(mark.userId)).rejects.toThrow(/row-level security/);
    await expect(insertFor(hr.userId)).resolves.toBeDefined();
  });

  it("only the owner (or HR) can remove a status", async () => {
    const del = (userId: string) =>
      db.as(userId, async () => (await db.query(`delete from public.employee_day_statuses where employee_id = $1 returning id`, [carlo.employeeId])).rows.length);
    expect(await del(mark.userId)).toBe(0);
    expect(await del(carlo.userId)).toBe(1);
  });
});

describe("leave on the company calendar", () => {
  it("teammates see the leave type and pending leave; others see approved leave as 'On leave' only", async () => {
    await addLeave(nico.employeeId, "SL", "2026-12-14", "2026-12-14", "approved", "T-1");
    await addLeave(nico.employeeId, "VL", "2026-12-21", "2026-12-21", "pending", "T-2");

    const teammate = (await calendar(carlo.userId)).filter((i) => i.kind === "leave");
    expect(teammate.map((i) => [i.title, i.status]).sort()).toEqual([["Sick Leave", "approved"], ["Vacation Leave", "pending"]]);

    const outsider = (await calendar(mark.userId)).filter((i) => i.kind === "leave");
    expect(outsider.map((i) => [i.title, i.status])).toEqual([["On leave", "approved"]]);

    const hrView = (await calendar(hr.userId)).filter((i) => i.kind === "leave");
    expect(hrView).toHaveLength(2);
  });

  it("filters by department", async () => {
    const opsOnly = await calendar(carlo.userId, "2026-12-01", "2026-12-31", ops);
    expect(opsOnly.filter((i) => i.kind === "leave" || i.kind === "status")).toEqual([]);
  });
});

describe("company events", () => {
  it("only calendar.manage can publish; department events reach only that department", async () => {
    const insert = (userId: string, title: string, audience = "all", dept: string | null = null) =>
      db.as(userId, () =>
        db.query(
          `insert into public.company_events (title, starts_on, ends_on, start_time, venue, audience, department_id)
           values ($1, '2026-12-18', '2026-12-18', '18:00', 'Head office', $2, $3)`,
          [title, audience, dept],
        ),
      );
    await expect(insert(carlo.userId, "Not allowed")).rejects.toThrow(/row-level security/);
    await insert(hr.userId, "Christmas party");
    await insert(hr.userId, "Engineering sprint review", "department", eng);

    const carloEvents = (await calendar(carlo.userId)).filter((i) => i.kind === "event").map((i) => i.title).sort();
    expect(carloEvents).toEqual(["Christmas party", "Engineering sprint review"]);
    const markEvents = (await calendar(mark.userId)).filter((i) => i.kind === "event");
    expect(markEvents.map((i) => i.title)).toEqual(["Christmas party"]);
    expect(markEvents[0].detail).toBe("Head office · 06:00 PM");
  });

  it("holidays are part of the feed", async () => {
    const holidays = (await calendar(mark.userId)).filter((i) => i.kind === "holiday").map((i) => i.title);
    expect(holidays).toContain("Christmas Day");
  });

  it("rejects ranges longer than 62 days", async () => {
    await expect(calendar(mark.userId, "2026-01-01", "2026-12-31")).rejects.toThrow(/62 days/);
  });
});
