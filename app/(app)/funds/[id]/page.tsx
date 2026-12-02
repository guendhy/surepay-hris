import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { differenceInCalendarDays, parseISO } from "date-fns";
import { can, requireUser } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { formatDate, formatDateTime, todayManila } from "@/lib/format";
import {
  BILLING_CYCLES,
  FUND_STATUS_LABELS,
  GENERAL_ACKNOWLEDGEMENT,
  GENERAL_CATEGORIES,
  PRESIDENT_NAME,
  RELEASE_METHODS,
  TRAVEL_ACKNOWLEDGEMENT,
  expenseLabel,
  labelOf,
  peso,
} from "@/lib/funds";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Alert, Card, Field, Input, PageHeader, Select, StatusBadge, Textarea } from "@/components/ui/primitives";
import { PrintButton } from "@/components/ui/print-button";
import { acknowledgeFundReceipt, cancelFundRequest, decideFundRequest, releaseFundRequest } from "../../me/funds/actions";

export const metadata: Metadata = { title: "Fund request" };

type FundRequest = {
  id: string;
  control_no: string;
  request_type: "travel" | "general";
  employee_id: string;
  purpose: string;
  destination: string | null;
  departure_date: string | null;
  return_date: string | null;
  mode_of_assignment: string | null;
  category: string | null;
  payee: string | null;
  billing_cycle: string | null;
  needed_by: string | null;
  account_name: string;
  bank_name: string;
  account_number_encrypted: string | null;
  account_number_last4: string;
  attachment_path: string | null;
  approval_request_id: string | null;
  total_amount: string;
  status: string;
  submitted_at: string;
  decided_by_name: string | null;
  decided_at: string | null;
  decision_comment: string | null;
  released_by_name: string | null;
  release_date: string | null;
  amount_released: string | null;
  release_method: string | null;
  release_reference: string | null;
  received_at: string | null;
  liquidation_due: string | null;
  employees: {
    first_name: string;
    last_name: string;
    departments: { name: string } | null;
    positions: { title: string } | null;
  } | null;
  fund_request_items: { id: string; category: string; description: string | null; amount: string; sort_order: number }[];
};

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="border-t border-border first:border-t-0">
      <h2 className="bg-brand-strong px-5 py-2 text-xs font-bold uppercase tracking-wide text-white">{title}</h2>
      <div className="px-5 py-4">{children}</div>
    </section>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1 border-b border-border py-2 last:border-b-0 sm:grid-cols-[220px_1fr]">
      <dt className="text-sm font-semibold text-foreground">{label}</dt>
      <dd className="text-sm text-foreground">{children}</dd>
    </div>
  );
}

export default async function FundRequestPage({ params, searchParams }: PageProps<"/funds/[id]">) {
  const session = await requireUser();
  const { id } = await params;
  const query = await searchParams;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();

  const supabase = await createClient();
  const { data } = await supabase
    .from("fund_requests")
    .select(
      "*, employees(first_name, last_name, departments!employees_department_id_fkey(name), positions(title)), fund_request_items(id, category, description, amount, sort_order)",
    )
    .eq("id", id)
    .maybeSingle();
  if (!data) notFound();
  const r = data as unknown as FundRequest;

  const mine = r.employee_id === session.employee?.id;
  type TrailRow = { step_order: number; step_label: string; approver_name: string | null; status: string; comment: string | null; acted_at: string | null; is_current: boolean };
  const [{ data: myTask }, { data: trailData }] = await Promise.all([
    r.approval_request_id && r.status === "pending"
      ? supabase.from("approval_tasks").select("id, step_order").eq("approval_request_id", r.approval_request_id).eq("approver_user_id", session.userId).eq("status", "pending").limit(1).maybeSingle()
      : Promise.resolve({ data: null }),
    r.approval_request_id ? supabase.rpc("get_approval_trail", { p_request_id: r.approval_request_id }) : Promise.resolve({ data: [] }),
  ]);
  const trail = (trailData ?? []) as TrailRow[];
  const currentStep = trail.find((t) => t.is_current);
  const canApprove = Boolean(myTask) && !mine;
  const canRelease = can(session, "fund.release") && !mine;
  const travel = r.request_type === "travel";
  const name = r.employees ? `${r.employees.first_name} ${r.employees.last_name}` : "—";
  const items = [...r.fund_request_items].sort((a, b) => a.sort_order - b.sort_order);

  // Full account number: the database returns it to the President / CEO and Accounting only;
  // everyone else (including the requester) sees the last 4 digits.
  let accountNumber = `•••• ${r.account_number_last4}`;
  if (can(session, "fund.approve") || can(session, "fund.release")) {
    const { data: account } = await supabase.from("fund_request_accounts").select("account_number").eq("fund_request_id", r.id).maybeSingle();
    if (account?.account_number) {
      accountNumber = account.account_number;
      await supabase.rpc("log_event", { p_action: "view.fund_account_number", p_context: { fund_request_id: r.id } });
    }
  }
  const days = r.departure_date && r.return_date ? differenceInCalendarDays(parseISO(r.return_date), parseISO(r.departure_date)) + 1 : null;

  return (
    <>
      <PageHeader
        title={`${travel ? "Travel Fund Request" : "Fund Request"} ${r.control_no}`}
        description={travel ? "Document code F-TVP-18A · Revision 0" : "Subscriptions and other company expenses"}
        breadcrumb={[mine ? { href: "/me/funds", label: "Fund requests" } : { href: "/funds", label: "Fund approvals & release" }]}
        actions={
          <div className="flex items-center gap-2">
            <StatusBadge status={r.status} label={FUND_STATUS_LABELS[r.status]} />
            <PrintButton />
          </div>
        }
      />
      {query.submitted === "1" && (
        <Alert tone="success" title="Submitted">
          Your request was sent to the President / CEO for approval. You will be notified of the decision.
        </Alert>
      )}

      <div className="mt-4 grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,360px)]">
        <Card className="overflow-hidden">
          <Section title={travel ? "Traveler information" : "Requester information"}>
            <dl>
              <Row label="Control no.">{r.control_no}</Row>
              <Row label={travel ? "Name of traveler" : "Requested by"}>{name}</Row>
              <Row label="Designation / Position">{r.employees?.positions?.title ?? "—"}</Row>
              <Row label="Department">{r.employees?.departments?.name ?? "—"}</Row>
            </dl>
          </Section>

          <Section title={travel ? "Travel details" : "Request details"}>
            <dl>
              {travel ? (
                <>
                  <Row label="Destination">{r.destination}</Row>
                  <Row label="Purpose of travel"><span className="whitespace-pre-line">{r.purpose}</span></Row>
                  <Row label="Date of departure">{formatDate(r.departure_date)}</Row>
                  <Row label="Date of return">{formatDate(r.return_date)}</Row>
                  <Row label="No. of days">{days ?? "—"}</Row>
                </>
              ) : (
                <>
                  <Row label="Category">{labelOf(GENERAL_CATEGORIES, r.category)}</Row>
                  {r.payee && <Row label="Payee / vendor">{r.payee}</Row>}
                  {r.billing_cycle && <Row label="Billing">{labelOf(BILLING_CYCLES, r.billing_cycle)}</Row>}
                  {r.needed_by && <Row label="Needed by">{formatDate(r.needed_by)}</Row>}
                  <Row label="Purpose"><span className="whitespace-pre-line">{r.purpose}</span></Row>
                </>
              )}
              {r.attachment_path && (
                <Row label="Attachment">
                  <a href={`/api/files?path=${encodeURIComponent(r.attachment_path)}`} className="font-medium text-brand-strong hover:underline" target="_blank" rel="noreferrer">
                    Open file
                  </a>
                </Row>
              )}
            </dl>
          </Section>

          <Section title={travel ? "Estimated budget breakdown" : "Amount requested"}>
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-brand-soft text-left">
                  <th className="px-3 py-2 font-semibold">{travel ? "Expense category" : "Item"}</th>
                  <th className="px-3 py-2 text-right font-semibold">Estimated amount (PHP)</th>
                </tr>
              </thead>
              <tbody>
                {items.map((i) => (
                  <tr key={i.id} className="border-b border-border">
                    <td className="px-3 py-2">{expenseLabel(i.category, i.description)}</td>
                    <td className="px-3 py-2 text-right">{peso(i.amount)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td className="px-3 py-2 font-bold">{travel ? "Total estimated budget" : "Total"}</td>
                  <td className="px-3 py-2 text-right font-bold">{peso(r.total_amount)}</td>
                </tr>
              </tfoot>
            </table>
          </Section>

          {travel && (
            <Section title="Authorization">
              <dl>
                <Row label="Travel assigned by (President)">{PRESIDENT_NAME}</Row>
                <Row label="Mode of assignment">{r.mode_of_assignment === "viber" ? "Viber message" : "Verbal"}</Row>
              </dl>
            </Section>
          )}

          <Section title="Payout account">
            <dl>
              <Row label="Account name">{r.account_name}</Row>
              <Row label="Bank / e-wallet">{r.bank_name}</Row>
              <Row label="Account number"><span className="font-mono">{accountNumber}</span></Row>
            </dl>
          </Section>

          <section className="grid border-t border-border text-sm sm:grid-cols-3">
            <div className="border-b border-border p-4 sm:border-b-0 sm:border-r">
              <p className="text-muted">Prepared by ({travel ? "Traveler" : "Requester"})</p>
              <p className="mt-2 font-semibold">{name}</p>
              <p className="text-xs text-muted">Submitted {formatDateTime(r.submitted_at)}</p>
            </div>
            <div className="border-b border-border p-4 sm:border-b-0 sm:border-r">
              <p className="text-muted">Authorized by (President / CEO)</p>
              <p className="mt-2 font-semibold">{r.decided_by_name ?? (travel ? PRESIDENT_NAME : "—")}</p>
              <p className="text-xs text-muted">
                {r.decided_at
                  ? `${r.status === "returned" ? "Returned" : r.status === "rejected" ? "Rejected" : "Approved"} ${formatDateTime(r.decided_at)}`
                  : "Waiting for approval"}
              </p>
              {r.decision_comment && <p className="mt-1 text-xs">“{r.decision_comment}”</p>}
            </div>
            <div className="p-4">
              <p className="text-muted">Fund released by (Accounting)</p>
              <p className="mt-2 font-semibold">{r.released_by_name ?? "—"}</p>
              <p className="text-xs text-muted">
                {r.amount_released
                  ? `Amount released: ${peso(r.amount_released)} · ${formatDate(r.release_date)} · ${labelOf(RELEASE_METHODS, r.release_method)}${r.release_reference ? ` · Ref ${r.release_reference}` : ""}`
                  : "Not released yet"}
              </p>
            </div>
          </section>
          <section className="border-t border-border p-4 text-sm">
            <p className="italic text-muted">{travel ? TRAVEL_ACKNOWLEDGEMENT : GENERAL_ACKNOWLEDGEMENT}</p>
            <p className="mt-2">
              Received by: <b>{r.received_at ? name : "—"}</b>
              {r.received_at && <span className="text-muted"> · {formatDateTime(r.received_at)}</span>}
            </p>
            {r.liquidation_due && (
              <p className="mt-1">
                Liquidation report due: <b>{formatDate(r.liquidation_due)}</b>
              </p>
            )}
          </section>
        </Card>

        <div className="flex flex-col gap-4 print:hidden lg:sticky lg:top-20">
          {trail.length > 0 && (
            <Card className="p-5">
              <h2 className="mb-3 text-[17px] font-bold">Approval progress</h2>
              <ol className="flex flex-col gap-2.5 text-sm">
                {trail.map((t, i) => (
                  <li key={`${t.step_order}-${i}`} className="flex gap-2.5">
                    <span
                      className={`mt-1 size-2.5 shrink-0 rounded-full ${t.status === "approved" ? "bg-success" : t.status === "pending" ? "bg-warning" : t.status === "upcoming" ? "border border-border-strong bg-transparent" : "bg-danger"}`}
                      aria-hidden="true"
                    />
                    <span>
                      <b>{t.step_label}</b>
                      <span className="block text-muted">
                        {t.status === "upcoming"
                          ? "Not reached yet"
                          : t.status === "pending"
                            ? `Waiting for ${t.approver_name ?? "approver"}`
                            : `${t.status.charAt(0).toUpperCase() + t.status.slice(1)} by ${t.approver_name ?? "—"}${t.acted_at ? ` · ${formatDateTime(t.acted_at)}` : ""}`}
                      </span>
                      {t.comment && <span className="block text-xs">“{t.comment}”</span>}
                    </span>
                  </li>
                ))}
                {r.status !== "rejected" && r.status !== "cancelled" && (
                  <li className="flex gap-2.5">
                    <span className={`mt-1 size-2.5 shrink-0 rounded-full ${r.released_by_name ? "bg-success" : "border border-border-strong"}`} aria-hidden="true" />
                    <span>
                      <b>Accounting release</b>
                      <span className="block text-muted">{r.released_by_name ? `Released by ${r.released_by_name}` : "After approval"}</span>
                    </span>
                  </li>
                )}
              </ol>
            </Card>
          )}
          {r.status === "pending" && canApprove && (
            <Card className="p-5">
              <h2 className="mb-1 text-[17px] font-bold">Your decision</h2>
              <p className="mb-3 text-sm text-muted">{currentStep?.step_label ?? "Approval"}</p>
              <ActionForm action={decideFundRequest} hideSubmit>
                <input type="hidden" name="id" value={r.id} />
                <Field label="Comment" htmlFor="comment" name="comment" hint="Required to return or reject">
                  <Textarea id="comment" name="comment" maxLength={1000} />
                </Field>
                <div className="flex flex-wrap gap-2">
                  <SubmitButton name="decision" value="approved">Approve</SubmitButton>
                  <SubmitButton name="decision" value="returned" variant="secondary">Return for changes</SubmitButton>
                  <SubmitButton name="decision" value="rejected" variant="danger-outline">Reject</SubmitButton>
                </div>
              </ActionForm>
            </Card>
          )}
          {r.status === "pending" && !canApprove && (
            <Card className="p-5 text-sm text-muted">Waiting for approval{currentStep ? `: ${currentStep.step_label}` : ""}.</Card>
          )}

          {r.status === "approved" && canRelease && (
            <Card className="p-5">
              <h2 className="mb-3 text-[17px] font-bold">Release funds</h2>
              <p className="mb-3 text-sm text-muted">
                Send to {r.account_name} · {r.bank_name} · <span className="font-mono">{accountNumber}</span>
              </p>
              <ActionForm action={releaseFundRequest} submitLabel="Mark as released">
                <input type="hidden" name="id" value={r.id} />
                <Field label="Amount released (PHP)" htmlFor="amount" name="amount" required>
                  <Input id="amount" name="amount" inputMode="decimal" defaultValue={Number(r.total_amount).toFixed(2)} required />
                </Field>
                <Field label="Released via" htmlFor="release_method" name="release_method" required>
                  <Select id="release_method" name="release_method" defaultValue="bank_transfer">
                    {RELEASE_METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                  </Select>
                </Field>
                <Field label="Reference no." htmlFor="release_reference" name="release_reference" hint="Transfer reference, check or voucher no.">
                  <Input id="release_reference" name="release_reference" maxLength={100} />
                </Field>
                <Field label="Release date" htmlFor="release_date" name="release_date" required>
                  <Input id="release_date" name="release_date" type="date" defaultValue={todayManila()} required />
                </Field>
              </ActionForm>
            </Card>
          )}
          {r.status === "approved" && !canRelease && (
            <Card className="p-5 text-sm text-muted">Approved. Waiting for Accounting to release the funds.</Card>
          )}

          {r.status === "released" && mine && (
            <Card className="p-5">
              <h2 className="mb-3 text-[17px] font-bold">Confirm receipt</h2>
              <ActionForm action={acknowledgeFundReceipt} submitLabel="I received the funds">
                <input type="hidden" name="id" value={r.id} />
                <label className="flex items-start gap-2 text-sm">
                  <input type="checkbox" name="confirm" className="mt-1" required />
                  <span>{travel ? TRAVEL_ACKNOWLEDGEMENT : GENERAL_ACKNOWLEDGEMENT}</span>
                </label>
              </ActionForm>
            </Card>
          )}

          {(r.status === "pending" || r.status === "returned") && mine && (
            <Card className="p-5">
              {r.status === "returned" && (
                <Alert tone="warning" title="Returned for changes">
                  {r.decision_comment ?? "See the comment."} Cancel this request and submit a corrected one.
                </Alert>
              )}
              <ActionForm action={cancelFundRequest} submitLabel="Cancel request" submitVariant="secondary" confirm="Cancel this request?">
                <input type="hidden" name="id" value={r.id} />
              </ActionForm>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
