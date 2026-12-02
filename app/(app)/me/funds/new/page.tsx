import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth/session";
import { todayManila } from "@/lib/format";
import { PageHeader } from "@/components/ui/primitives";
import { FundForm } from "./fund-form";

export const metadata: Metadata = { title: "New fund request" };

export default async function NewFundRequestPage({ searchParams }: PageProps<"/me/funds/new">) {
  const session = await requireUser();
  if (!session.employee) redirect("/me/funds");
  const params = await searchParams;
  const type = params.type === "general" ? "general" : "travel";
  const e = session.employee;

  return (
    <>
      <PageHeader
        title={type === "travel" ? "Travel Fund Request" : "Fund Request"}
        description={
          type === "travel"
            ? "Form F-TVP-18A · cash advance for official travel. Goes through the fund approval flow, then Accounting releases it."
            : "For subscriptions, software, equipment, supplies or services — not travel. Goes through the fund approval flow, then Accounting releases it."
        }
        breadcrumb={[{ href: "/me/funds", label: "Fund requests" }]}
      />
      <FundForm
        type={type}
        today={todayManila()}
        requester={{ name: `${e.first_name} ${e.last_name}`, position: e.position_title, department: e.department_name }}
      />
    </>
  );
}
