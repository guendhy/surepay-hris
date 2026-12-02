import type { Metadata } from "next";
import Link from "next/link";
import { can, requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { formatDate } from "@/lib/format";
import { FUND_STATUS_LABELS, GENERAL_CATEGORIES, labelOf, peso } from "@/lib/funds";
import { Card, EmptyState, PageHeader, StatusBadge, TabLinks, Table, Td, Th } from "@/components/ui/primitives";

export const metadata: Metadata = { title: "Fund approvals & release" };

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
  employees: { first_name: string; last_name: string } | null;
};

const VIEWS = {
  approval: { label: "For approval", statuses: ["pending"] },
  release: { label: "For release", statuses: ["approved"] },
  released: { label: "Released", statuses: ["released", "received"] },
  all: { label: "All", statuses: [] as string[] },
} as const;
type View = keyof typeof VIEWS;

export default async function FundQueuePage({ searchParams }: PageProps<"/funds">) {
  const session = await requirePermission("fund.view_all");
  const params = await searchParams;
  const fallback: View = can(session, "fund.release") && !can(session, "fund.approve") ? "release" : "approval";
  const view: View = typeof params.view === "string" && params.view in VIEWS ? (params.view as View) : fallback;

  const supabase = await createClient();
  const select = "id, control_no, request_type, purpose, destination, category, total_amount, amount_released, status, submitted_at, employees(first_name, last_name)";
  let query = supabase.from("fund_requests").select(select).order("submitted_at", { ascending: view !== "all" && view !== "released" }).limit(200);
  if (VIEWS[view].statuses.length) query = query.in("status", [...VIEWS[view].statuses]);

  const [{ data }, { count: pending }, { count: forRelease }] = await Promise.all([
    query,
    supabase.from("fund_requests").select("id", { count: "exact", head: true }).eq("status", "pending"),
    supabase.from("fund_requests").select("id", { count: "exact", head: true }).eq("status", "approved"),
  ]);
  const rows = (data ?? []) as unknown as Row[];
  const sum = rows.reduce((s, r) => s + Number(r.amount_released ?? r.total_amount), 0);

  return (
    <>
      <PageHeader
        title="Fund approvals & release"
        description="Travel and other fund requests. They follow the fund approval flow (Settings → Approval flows); Accounting then releases and records the amount."
      />
      <TabLinks
        active={view}
        tabs={(Object.keys(VIEWS) as View[]).map((key) => ({
          key,
          label: VIEWS[key].label,
          href: `/funds?view=${key}`,
          count: key === "approval" ? pending ?? 0 : key === "release" ? forRelease ?? 0 : undefined,
        }))}
      />
      <Card>
        {rows.length === 0 ? (
          <EmptyState title="Nothing here">Requests appear here as they move through approval and release.</EmptyState>
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Control no.</Th>
                <Th>Requested by</Th>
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
                  <Td className="whitespace-nowrap">{r.employees ? `${r.employees.first_name} ${r.employees.last_name}` : "—"}</Td>
                  <Td>{r.request_type === "travel" ? "Travel" : labelOf(GENERAL_CATEGORIES, r.category)}</Td>
                  <Td className="max-w-72 truncate text-muted">{r.request_type === "travel" ? `${r.destination} — ${r.purpose}` : r.purpose}</Td>
                  <Td className="whitespace-nowrap text-right">{peso(r.amount_released ?? r.total_amount)}</Td>
                  <Td><StatusBadge status={r.status} label={FUND_STATUS_LABELS[r.status]} /></Td>
                  <Td className="whitespace-nowrap">{formatDate(r.submitted_at)}</Td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <Td colSpan={4} className="font-semibold">Total ({rows.length})</Td>
                <Td className="whitespace-nowrap text-right font-semibold">{peso(sum)}</Td>
                <Td colSpan={2} />
              </tr>
            </tfoot>
          </Table>
        )}
      </Card>
    </>
  );
}
