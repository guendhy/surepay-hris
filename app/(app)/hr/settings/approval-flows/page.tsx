import type { Metadata } from "next";
import { requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { humanize } from "@/lib/format";
import { ActionForm } from "@/components/ui/action-form";
import { Badge, Button, Card, CardBody, CardHeader, Field, Input, PageHeader, Select, TabLinks } from "@/components/ui/primitives";
import { createFlow, toggleFlow } from "./actions";

export const metadata: Metadata = { title: "Approval flows" };

type Flow = {
  id: string;
  name: string;
  request_type: string;
  leave_type_id: string | null;
  fund_type: string | null;
  department_id: string | null;
  is_active: boolean;
  approval_flow_steps: { step_order: number; approver_kind: string; role_code: string | null; approver_user_id: string | null; label: string | null; escalate_after_days: number }[];
};

const KINDS = {
  leave: { label: "Leave", help: "Most specific active flow wins: leave type + department, then leave type, then department, then the default. Steps with nobody to resolve are skipped; if nobody resolves, HR managers receive the request." },
  fund: { label: "Fund requests", help: "Most specific active flow wins: fund type + department, then fund type, then department, then the general flow (the newest wins on a tie). After the last approval the request goes to Accounting for release. If nobody resolves, the President / CEO receives it." },
} as const;
type Kind = keyof typeof KINDS;

export default async function ApprovalFlowsPage({ searchParams }: PageProps<"/hr/settings/approval-flows">) {
  await requirePermission("approvals.configure");
  const params = await searchParams;
  const kind: Kind = params.type === "fund" ? "fund" : "leave";
  const supabase = await createClient();
  const [{ data: flows }, { data: types }, { data: depts }, { data: roles }, { data: people }] = await Promise.all([
    supabase
      .from("approval_flows")
      .select("id, name, request_type, leave_type_id, fund_type, department_id, is_active, approval_flow_steps(step_order, approver_kind, role_code, approver_user_id, label, escalate_after_days)")
      .eq("request_type", kind)
      .order("created_at"),
    supabase.from("leave_types").select("id, name").order("sort_order"),
    supabase.from("departments").select("id, name").order("name"),
    supabase.from("roles").select("code, name").order("name"),
    supabase.rpc("get_delegate_candidates"),
  ]);
  const candidates = (people ?? []) as { user_id: string; full_name: string }[];
  const typeName = (id: string | null) => (id ? types?.find((t) => t.id === id)?.name : null);
  const deptName = (id: string | null) => (id ? depts?.find((d) => d.id === id)?.name : null);
  const personName = (id: string | null) => (id ? candidates.find((c) => c.user_id === id)?.full_name ?? "A specific person" : "—");
  const scope = (f: Flow) =>
    [
      f.request_type === "fund"
        ? f.fund_type === "travel"
          ? "Travel fund requests"
          : f.fund_type === "general"
            ? "Other fund requests"
            : "All fund requests"
        : typeName(f.leave_type_id) ?? "All leave types",
      deptName(f.department_id) ?? "all departments",
    ].join(" · ");
  const stepText = (s: Flow["approval_flow_steps"][number]) =>
    s.label ||
    (s.approver_kind === "role"
      ? roles?.find((r) => r.code === s.role_code)?.name
      : s.approver_kind === "user"
        ? personName(s.approver_user_id)
        : humanize(s.approver_kind));

  return (
    <>
      <PageHeader title="Approval flows" description={KINDS[kind].help} />
      <TabLinks
        active={kind}
        tabs={(Object.keys(KINDS) as Kind[]).map((k) => ({ key: k, label: KINDS[k].label, href: `/hr/settings/approval-flows?type=${k}` }))}
      />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="flex flex-col gap-4 lg:col-span-2">
          {((flows ?? []) as Flow[]).length === 0 && (
            <Card className="p-5 text-sm text-muted">No {KINDS[kind].label.toLowerCase()} flows yet. Create one with the form.</Card>
          )}
          {((flows ?? []) as Flow[]).map((f) => (
            <Card key={f.id}>
              <CardHeader
                title={f.name}
                description={scope(f)}
                action={
                  <div className="flex items-center gap-2">
                    {f.is_active ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>}
                    <form action={toggleFlow}>
                      <input type="hidden" name="id" value={f.id} />
                      <input type="hidden" name="is_active" value={String(!f.is_active)} />
                      <Button size="sm" variant="ghost" type="submit">{f.is_active ? "Deactivate" : "Activate"}</Button>
                    </form>
                  </div>
                }
              />
              <CardBody>
                <ol className="flex flex-wrap items-center gap-2 text-sm">
                  {[...f.approval_flow_steps].sort((a, b) => a.step_order - b.step_order).map((s, i) => (
                    <li key={s.step_order} className="flex items-center gap-2">
                      {i > 0 && <span className="text-muted">→</span>}
                      <span className="rounded-md border border-border px-2.5 py-1">
                        {s.step_order}. {stepText(s)}
                        {s.label && (
                          <span className="ml-1 text-xs text-muted">
                            ({s.approver_kind === "role" ? roles?.find((r) => r.code === s.role_code)?.name : s.approver_kind === "user" ? personName(s.approver_user_id) : humanize(s.approver_kind)})
                          </span>
                        )}
                        <span className="ml-1 text-xs text-muted">· {s.escalate_after_days ? `escalates after ${s.escalate_after_days}d` : "no escalation"}</span>
                      </span>
                    </li>
                  ))}
                  {f.request_type === "fund" && (
                    <li className="flex items-center gap-2">
                      <span className="text-muted">→</span>
                      <span className="rounded-md border border-dashed border-border px-2.5 py-1 text-muted">Accounting releases</span>
                    </li>
                  )}
                </ol>
              </CardBody>
            </Card>
          ))}
        </div>
        <Card className="self-start">
          <CardHeader title={`New ${kind === "fund" ? "fund request" : "leave"} flow`} />
          <CardBody>
            <ActionForm action={createFlow} submitLabel="Create flow" resetOnSuccess>
              <input type="hidden" name="request_type" value={kind} />
              <Field label="Name" htmlFor="name" name="name" required>
                <Input id="name" name="name" placeholder={kind === "fund" ? "e.g. Accounting review then CEO" : "e.g. Maternity leave — HR review"} required />
              </Field>
              {kind === "leave" ? (
                <Field label="Leave type" htmlFor="leave_type_id" name="leave_type_id">
                  <Select id="leave_type_id" name="leave_type_id" defaultValue="">
                    <option value="">All leave types</option>
                    {(types ?? []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </Select>
                </Field>
              ) : (
                <Field label="Applies to" htmlFor="fund_type" name="fund_type">
                  <Select id="fund_type" name="fund_type" defaultValue="">
                    <option value="">All fund requests</option>
                    <option value="travel">Travel fund requests only</option>
                    <option value="general">Other fund requests only (subscriptions etc.)</option>
                  </Select>
                </Field>
              )}
              <Field label="Department" htmlFor="department_id" name="department_id">
                <Select id="department_id" name="department_id" defaultValue="">
                  <option value="">All departments</option>
                  {(depts ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </Select>
              </Field>
              {[1, 2, 3, 4].map((i) => (
                <fieldset key={i} className="grid grid-cols-2 gap-2 rounded-md border border-border p-3">
                  <legend className="px-1 text-xs font-medium text-muted">Step {i}{i > 1 ? " (optional)" : ""}</legend>
                  <Select
                    name={`step${i}_kind`}
                    defaultValue={i === 1 ? (kind === "fund" ? "role" : "supervisor") : ""}
                    aria-label={`Step ${i} approver`}
                    className="col-span-2"
                  >
                    <option value="">—</option>
                    <option value="supervisor">Immediate supervisor</option>
                    <option value="department_head">Department head</option>
                    <option value="role">Everyone with a role</option>
                    <option value="user">A specific person</option>
                  </Select>
                  <Select name={`step${i}_role`} defaultValue="" aria-label={`Step ${i} role`}>
                    <option value="">(role)</option>
                    {(roles ?? []).map((r) => <option key={r.code} value={r.code}>{r.name}</option>)}
                  </Select>
                  <Select name={`step${i}_user`} defaultValue="" aria-label={`Step ${i} person`}>
                    <option value="">(person)</option>
                    {candidates.map((c) => <option key={c.user_id} value={c.user_id}>{c.full_name}</option>)}
                  </Select>
                  <Input name={`step${i}_label`} maxLength={80} placeholder={kind === "fund" ? (i === 1 ? "Label, e.g. Accounting review" : "Label, e.g. CEO approval") : "Label (optional)"} className="col-span-2" aria-label={`Step ${i} label`} />
                  <label className="col-span-2 flex items-center gap-2 text-xs text-muted">
                    Escalate to HR after
                    <Input name={`step${i}_escalate`} type="number" min={0} max={30} defaultValue={kind === "fund" ? 0 : 2} className="h-8 w-16" />
                    working days (0 = never)
                  </label>
                </fieldset>
              ))}
              {kind === "fund" && (
                <p className="text-xs text-muted">
                  Example: Step 1 = Everyone with a role → Accounting (“Accounting review”), Step 2 = Everyone with a role → President / CEO (“CEO approval”). After the last step, Accounting releases the funds. To replace the default flow, deactivate it.
                </p>
              )}
            </ActionForm>
          </CardBody>
        </Card>
      </div>
    </>
  );
}
