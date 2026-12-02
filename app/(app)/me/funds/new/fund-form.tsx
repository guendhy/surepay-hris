"use client";

import { useActionState, useState } from "react";
import Link from "next/link";
import { differenceInCalendarDays, parseISO } from "date-fns";
import { initialActionState } from "@/lib/action";
import { BILLING_CYCLES, GENERAL_CATEGORIES, PRESIDENT_NAME, TRAVEL_EXPENSES, peso } from "@/lib/funds";
import { Alert, Button, Card, Field, Input, Select, Textarea, buttonClass } from "@/components/ui/primitives";
import { SubmitButton } from "@/components/ui/action-form";
import { submitFundRequest } from "../actions";

type Requester = { name: string; position: string | null; department: string | null };

function SectionTitle({ children }: { children: string }) {
  return <h2 className="-mx-5 bg-brand-strong px-5 py-2 text-xs font-bold uppercase tracking-wide text-white md:-mx-6 md:px-6">{children}</h2>;
}

const toNumber = (v: string) => {
  const n = Number(v.replace(/,/g, ""));
  return Number.isFinite(n) && n > 0 ? n : 0;
};

export function FundForm({ type, today, requester }: { type: "travel" | "general"; today: string; requester: Requester }) {
  const [state, action] = useActionState(submitFundRequest, initialActionState);
  const [fixed, setFixed] = useState<Record<string, string>>({});
  const [rows, setRows] = useState<{ key: number; description: string; amount: string }[]>([{ key: 0, description: "", amount: "" }]);
  const [departure, setDeparture] = useState(today);
  const [ret, setRet] = useState(today);
  const [fileName, setFileName] = useState<string | null>(null);
  const err = state.fieldErrors ?? {};

  const total =
    Object.values(fixed).reduce((s, v) => s + toNumber(v), 0) + rows.reduce((s, r) => s + toNumber(r.amount), 0);
  const days = departure && ret && ret >= departure ? differenceInCalendarDays(parseISO(ret), parseISO(departure)) + 1 : null;
  const travel = type === "travel";

  const updateRow = (key: number, patch: Partial<{ description: string; amount: string }>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  return (
    <form action={action} className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,340px)]">
      <input type="hidden" name="request_type" value={type} />
      <Card className="overflow-hidden">
        <div className="flex flex-col gap-5 px-5 pb-5 md:px-6">
          <SectionTitle>{travel ? "Traveler information" : "Requester information"}</SectionTitle>
          <dl className="grid gap-3 text-sm sm:grid-cols-3">
            <div><dt className="text-xs text-muted">{travel ? "Name of traveler" : "Requested by"}</dt><dd className="font-medium">{requester.name}</dd></div>
            <div><dt className="text-xs text-muted">Designation / Position</dt><dd className="font-medium">{requester.position ?? "—"}</dd></div>
            <div><dt className="text-xs text-muted">Department</dt><dd className="font-medium">{requester.department ?? "—"}</dd></div>
          </dl>
          <p className="text-xs text-muted">The control number is assigned when you submit.</p>

          <SectionTitle>{travel ? "Travel details" : "Request details"}</SectionTitle>
          {travel ? (
            <>
              <Field label="Destination" htmlFor="destination" required error={err.destination}>
                <Input id="destination" name="destination" required maxLength={200} placeholder="e.g. Cebu City" />
              </Field>
              <Field label="Purpose of travel" htmlFor="purpose" required error={err.purpose}>
                <Textarea id="purpose" name="purpose" required maxLength={1000} placeholder="e.g. Proposal presentation to a partner bank" />
              </Field>
              <div className="grid gap-4 sm:grid-cols-3">
                <Field label="Date of departure" htmlFor="departure_date" required error={err.departure_date}>
                  <Input id="departure_date" name="departure_date" type="date" required value={departure} onChange={(e) => setDeparture(e.target.value)} />
                </Field>
                <Field label="Date of return" htmlFor="return_date" required error={err.return_date}>
                  <Input id="return_date" name="return_date" type="date" required value={ret} min={departure} onChange={(e) => setRet(e.target.value)} />
                </Field>
                <div className="flex flex-col gap-1.5">
                  <span className="text-[13px] font-semibold">No. of days</span>
                  <span className="flex h-10 items-center rounded-[var(--radius-control)] bg-surface-muted px-3 text-sm font-semibold">{days ?? "—"}</span>
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Category" htmlFor="category" required error={err.category}>
                  <Select id="category" name="category" defaultValue="subscription" required>
                    {GENERAL_CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                  </Select>
                </Field>
                <Field label="Billing" htmlFor="billing_cycle" error={err.billing_cycle} hint="For subscriptions">
                  <Select id="billing_cycle" name="billing_cycle" defaultValue="">
                    <option value="">—</option>
                    {BILLING_CYCLES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                  </Select>
                </Field>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Payee / vendor" htmlFor="payee" error={err.payee} hint="Optional, e.g. Google Workspace">
                  <Input id="payee" name="payee" maxLength={200} />
                </Field>
                <Field label="Needed by" htmlFor="needed_by" error={err.needed_by} hint="Optional">
                  <Input id="needed_by" name="needed_by" type="date" min={today} />
                </Field>
              </div>
              <Field label="Purpose" htmlFor="purpose" required error={err.purpose}>
                <Textarea id="purpose" name="purpose" required maxLength={1000} placeholder="What the funds are for and why" />
              </Field>
            </>
          )}

          <SectionTitle>{travel ? "Estimated budget breakdown" : "Amount requested"}</SectionTitle>
          <div className="flex flex-col gap-2">
            {travel &&
              TRAVEL_EXPENSES.map((e) => (
                <div key={e.value} className="grid items-center gap-2 sm:grid-cols-[1fr_180px]">
                  <label htmlFor={`amount_${e.value}`} className="text-sm">{e.label}</label>
                  <Input
                    id={`amount_${e.value}`}
                    name={`amount_${e.value}`}
                    inputMode="decimal"
                    placeholder="0.00"
                    className="text-right"
                    value={fixed[e.value] ?? ""}
                    onChange={(ev) => setFixed((f) => ({ ...f, [e.value]: ev.target.value }))}
                  />
                </div>
              ))}
            <p className="mt-2 text-xs font-semibold text-muted">{travel ? "Other expenses (please specify)" : "Items"}</p>
            {rows.map((r, i) => (
              <div key={r.key} className="grid items-center gap-2 sm:grid-cols-[1fr_180px_auto]">
                <Input
                  name="row_description"
                  aria-label={travel ? `Other expense ${i + 1}` : `Item ${i + 1}`}
                  placeholder={travel ? "e.g. Printing of proposal" : "e.g. Workspace Business Standard, 5 seats"}
                  maxLength={200}
                  value={r.description}
                  onChange={(ev) => updateRow(r.key, { description: ev.target.value })}
                />
                <Input
                  name="row_amount"
                  aria-label={`Amount ${i + 1}`}
                  inputMode="decimal"
                  placeholder="0.00"
                  className="text-right"
                  value={r.amount}
                  onChange={(ev) => updateRow(r.key, { amount: ev.target.value })}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={`Remove row ${i + 1}`}
                  disabled={rows.length === 1}
                  onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
                >
                  ×
                </Button>
              </div>
            ))}
            <div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={rows.length >= 20}
                onClick={() => setRows((rs) => [...rs, { key: Math.max(...rs.map((x) => x.key)) + 1, description: "", amount: "" }])}
              >
                + Add row
              </Button>
            </div>
            {err.items && <p className="text-xs font-medium text-danger">{err.items.join(" ")}</p>}
            <div className="mt-2 flex items-center justify-between rounded-[10px] bg-brand-soft px-4 py-3">
              <span className="text-sm font-bold">{travel ? "Total estimated budget" : "Total amount requested"}</span>
              <span className="text-lg font-bold text-brand-strong">{peso(total)}</span>
            </div>
          </div>

          {travel && (
            <>
              <SectionTitle>Authorization</SectionTitle>
              <dl className="grid gap-3 text-sm sm:grid-cols-2">
                <div><dt className="text-xs text-muted">Travel assigned by (President)</dt><dd className="font-medium">{PRESIDENT_NAME}</dd></div>
              </dl>
              <fieldset className="flex flex-col gap-1.5">
                <legend className="mb-1.5 text-[13px] font-semibold">Mode of assignment <span className="text-danger">*</span></legend>
                <div className="flex gap-4 text-sm">
                  <label className="flex items-center gap-2"><input type="radio" name="mode_of_assignment" value="verbal" required /> Verbal</label>
                  <label className="flex items-center gap-2"><input type="radio" name="mode_of_assignment" value="viber" /> Viber message</label>
                </div>
                {err.mode_of_assignment && <p className="text-xs font-medium text-danger">{err.mode_of_assignment.join(" ")}</p>}
              </fieldset>
            </>
          )}

          <SectionTitle>Where to send the funds</SectionTitle>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Account name" htmlFor="account_name" required error={err.account_name}>
              <Input id="account_name" name="account_name" required maxLength={150} defaultValue={travel ? requester.name : ""} />
            </Field>
            <Field label="Bank / e-wallet" htmlFor="bank_name" required error={err.bank_name}>
              <Input id="bank_name" name="bank_name" required maxLength={100} placeholder="e.g. BDO, BPI, GCash" />
            </Field>
          </div>
          <Field label="Account number" htmlFor="account_number" required error={err.account_number} hint="Only the President / CEO and Accounting can see the full number; others see the last 4 digits.">
            <Input id="account_number" name="account_number" required inputMode="numeric" autoComplete="off" maxLength={34} />
          </Field>

          <Field label={travel ? "Supporting document" : "Quotation / invoice"} htmlFor="attachment" error={err.attachment} hint="Optional · PDF, JPG, PNG or DOCX · up to 10 MB">
            <Input id="attachment" name="attachment" type="file" accept=".pdf,.jpg,.jpeg,.png,.docx" onChange={(e) => setFileName(e.target.files?.[0]?.name ?? null)} />
          </Field>
          {fileName && <p className="-mt-3 text-xs text-muted">Selected: {fileName}</p>}

          {state.message && !state.ok && <Alert tone="danger">{state.message}</Alert>}
        </div>
        <div className="sticky bottom-0 flex items-center justify-end gap-2 border-t border-border bg-surface/95 px-5 py-3.5 md:px-6">
          <Link href="/me/funds" className={buttonClass("ghost")}>Cancel</Link>
          <SubmitButton size="lg">Submit for approval</SubmitButton>
        </div>
      </Card>

      <Card className="px-5 py-4 lg:sticky lg:top-20">
        <h2 className="text-[17px] font-bold">What happens next</h2>
        <ol className="mt-3 flex list-decimal flex-col gap-2 pl-5 text-sm text-foreground">
          <li>It goes through the approval steps HR set up (for example Accounting review, then the President / CEO). Each approver can approve, return or reject it.</li>
          <li>Accounting releases the funds to the account above and records the amount.</li>
          <li>You confirm receipt in the system{travel ? " and submit your Travel Liquidation Report within 5 working days after return" : ""}.</li>
        </ol>
        <p className="mt-4 text-sm text-muted">Total so far</p>
        <p className="text-2xl font-bold text-brand-strong">{peso(total)}</p>
      </Card>
    </form>
  );
}
