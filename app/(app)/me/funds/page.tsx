import type { Metadata } from "next";
import Link from "next/link";
import { requireUser } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { formatDate } from "@/lib/format";
import { FUND_STATUS_LABELS, GENERAL_CATEGORIES, labelOf, peso } from "@/lib/funds";
import { Card, CardHeader, EmptyState, PageHeader, StatusBadge, Table, Td, Th, buttonClass } from "@/components/ui/primitives";

export const metadata: Metadata = { title: "Fund requests" };

type Row = {
  id: string;
  control_no: string;
  request_type: string;
  purpose: string;
  destination: string | null;
  category: string | null;
  total_amount: string;
  amount_released: string | null;
  status: string;
  submitted_at: string;
};

export default async function MyFundRequestsPage() {
  const session = await requireUser();
  const supabase = await createClient();
  const { data } = session.employee
    ? await supabase
        .from("fund_requests")
        .select("id, control_no, request_type, purpose, destination, category, total_amount, amount_released, status, submitted_at")
        .eq("employee_id", session.employee.id)
        .order("submitted_at", { ascending: false })
        .limit(100)
    : { data: [] };
  const rows = (data ?? []) as Row[];

  return (
    <>
      <PageHeader
        title="Fund requests"
        description="Request a travel cash advance or funds for subscriptions and other company expenses. It is approved through the fund approval flow, then Accounting releases it."
        actions={
          session.employee && (
            <div className="flex flex-wrap gap-2">
              <Link href="/me/funds/new?type=travel" className={buttonClass("primary", "sm")}>
                Travel fund request
              </Link>
              <Link href="/me/funds/new?type=general" className={buttonClass("secondary", "sm")}>
                Other fund request
              </Link>
            </div>
          )
        }
      />
      <Card>
        <CardHeader title="My requests" />
        {rows.length === 0 ? (
          <EmptyState title="No fund requests yet">Use the buttons above to start one.</EmptyState>
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Control no.</Th>
                <Th>Type</Th>
                <Th>For</Th>
                <Th className="text-right">Amount</Th>
                <Th>Status</Th>
                <Th>Submitted</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <Td>
                    <Link href={`/funds/${r.id}`} className="font-semibold text-brand-strong hover:underline">
                      {r.control_no}
                    </Link>
                  </Td>
                  <Td>{r.request_type === "travel" ? "Travel" : labelOf(GENERAL_CATEGORIES, r.category)}</Td>
                  <Td className="max-w-72 truncate text-muted">{r.request_type === "travel" ? `${r.destination} — ${r.purpose}` : r.purpose}</Td>
                  <Td className="whitespace-nowrap text-right">{peso(r.amount_released ?? r.total_amount)}</Td>
                  <Td><StatusBadge status={r.status} label={FUND_STATUS_LABELS[r.status]} /></Td>
                  <Td className="whitespace-nowrap">{formatDate(r.submitted_at)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </>
  );
}
