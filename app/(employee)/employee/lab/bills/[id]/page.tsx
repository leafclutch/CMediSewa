import { notFound, redirect } from "next/navigation";
import { can, requireTenant } from "@/lib/auth/context";
import { getBill } from "@/lib/pharmacy/data";
import { labOrderOf } from "@/lib/lab/data";
import { BillView } from "@/components/billing/bill-view";
import { Panel } from "@/components/ui/primitives";

export const dynamic = "force-dynamic";
export const metadata = { title: "Lab bill" };

// A lab bill: the shared printable bill, then what the lab noted about the case (never printed).
export default async function LabBill({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireTenant({ operation: "front_desk.operate", next: "/employee/lab" });
  if (!can(ctx, "view_lab") && !can(ctx, "manage_lab_orders")) redirect("/employee");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const [b, o] = await Promise.all([getBill(ctx.tenantId, id), labOrderOf(ctx.tenantId, id)]);
  if (!b || !o) notFound();
  const notes: [string, string][] = [["Collection centre", o.centre], ["Sample collection agent", o.agent ?? ""], ["Online report", o.onlineReport ? "Requested" : ""], ["Patient history", o.history ?? ""], ["Remarks", o.remarks ?? ""]];
  return (
    <>
      <BillView b={b} back={{ href: "/employee/lab?tab=day", label: "Back to lab bills" }} canCollect={can(ctx, "manage_lab_orders") || can(ctx, "manage_billing")} canReturn={false} canVoid={can(ctx, "void_invoices")} />
      <div className="mx-auto mt-5 max-w-xl print:hidden">
        <Panel title="Case details"><dl className="grid grid-cols-[11rem_1fr] gap-y-1.5">{notes.filter(([, v]) => v).map(([k, v]) => (
          <div key={k} className="contents"><dt className="text-ink-soft">{k}</dt><dd className="whitespace-pre-wrap break-words">{v}</dd></div>))}</dl></Panel>
      </div>
    </>
  );
}
