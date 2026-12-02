import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * employees ↔ departments has two relationships (employees.department_id and
 * departments.head_employee_id), so PostgREST rejects a bare `departments(...)`
 * embed from employees (PGRST201) and the page crashes. Always name the FK:
 * `departments!employees_department_id_fkey(...)`.
 */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" || name.startsWith(".") ? [] : sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

describe("Supabase queries", () => {
  it("never embeds departments from employees without naming the relationship", () => {
    const offenders = ["app", "lib"]
      .flatMap((d) => sourceFiles(join(process.cwd(), d)))
      .filter((file) => /from\("employees"\)[\s\S]{0,400}?[\s,"]departments\(/.test(readFileSync(file, "utf8")));
    expect(offenders).toEqual([]);
  });
});
