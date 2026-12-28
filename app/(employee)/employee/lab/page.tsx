import Link from "next/link";
import { redirect } from "next/navigation";
import { can, requireTenant } from "@/lib/auth/context";
import { todayIn } from "@/lib/desk/data";
import { labDay, labDoctors, labPlaces, labReferrers, labTests, lastLabNo } from "@/lib/lab/data";
import { LabBillForm } from "@/components/lab/bill-form";
import { LabDayList } from "@/components/lab/day-list";
import { LabReferralLists, LabTestList } from "@/components/lab/lists";
import { LiveRefresh } from "@/components/notify/live-refresh";
import { PageHeader } from "@/components/ui/primitives";
import { cn } from "@/lib/cn";

export const metadata = { title: "Lab" };
export const dynamic = "force-dynamic";

type Tab = "bill" | "day" | "tests" | "referrals";
const TITLE: Record<Tab, string> = { bill: "New bill", day: "Lab bills", tests: "Tests and rates", referrals: "Referrals" };
const shift = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const validDate = (d?: string) => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) && shift(d, 0) === d;

// The laboratory (D-167), separate from the pharmacy: its own tests and rates, its referrals, its
// bill form and its day list. Tabs follow the permissions the clinic admin gave.
export default async function LabDesk({ searchParams }: { searchParams: Promise<{ tab?: string; date?: string }> }) {
  const ctx = await requireTenant({ operation: "front_desk.operate", next: "/employee/lab" });
  const bills = can(ctx, "manage_lab_orders"), rates = can(ctx, "manage_lab_tests"), view = can(ctx, "view_lab") || bills;
  if (!view && !rates) redirect("/employee");
  const sp = await searchParams;
  const tabs: Tab[] = [...(bills ? ["bill" as const] : []), ...(view ? ["day" as const] : []), ...(rates ? ["tests" as const] : []), ...(bills ? ["referrals" as const] : [])];
  const tab = tabs.find((t) => t === sp.tab) ?? tabs[0]!;
  const today = todayIn(), date = validDate(sp.date) && sp.date! <= today ? sp.date! : today;

  let body: React.ReactNode, subtitle: React.ReactNode = null;
  if (tab === "bill") {
    const [tests, doctors, referrers, places, last] = await Promise.all([labTests(ctx.tenantId), labDoctors(ctx.tenantId), labReferrers(ctx.tenantId), labPlaces(ctx.tenantId), lastLabNo(ctx.tenantId)]);
    subtitle = last ? `Last lab no. ${last}` : null;
    body = <LabBillForm tests={tests.filter((t) => t.active)} doctors={doctors} referrers={referrers.filter((r) => r.active)} places={places.filter((x) => x.active)} canEditTests={rates} />;
  } else if (tab === "day") {
    const rows = await labDay(ctx.tenantId, date);
    const step = "rounded-control border border-line-strong bg-surface px-3 py-2 hover:bg-sunken";
    body = (
      <>
        <LiveRefresh topics={["billing"]} />
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <Link href={`/employee/lab?tab=day&date=${shift(date, -1)}`} aria-label="Day before" className={step}>‹</Link>
          <form action="/employee/lab" className="flex gap-2"><input type="hidden" name="tab" value="day" />
            <input key={date} type="date" name="date" aria-label="Date" defaultValue={date} max={today} className={step} /><button className={step}>Show</button></form>
          {date < today ? <><Link href={`/employee/lab?tab=day&date=${shift(date, 1)}`} aria-label="Day after" className={step}>›</Link><Link href="/employee/lab?tab=day" className={step}>Today</Link></> : null}
        </div>
        <LabDayList key={date} rows={rows} />
      </>);
  } else if (tab === "tests") body = <LabTestList tests={await labTests(ctx.tenantId)} />;
  else { const [d, r, x] = await Promise.all([labDoctors(ctx.tenantId), labReferrers(ctx.tenantId), labPlaces(ctx.tenantId)]); body = <LabReferralLists doctors={d} referrers={r} places={x} />; }

  return (
    <>
      <PageHeader title="Lab" subtitle={subtitle} />
      <nav aria-label="Lab" className="mb-6 flex flex-wrap gap-2">{tabs.map((t) => (
        <Link key={t} href={`/employee/lab?tab=${t}`} aria-current={t === tab ? "page" : undefined}
          className={cn("rounded-control border px-4 py-2", t === tab ? "border-pine bg-pine-tint font-medium text-pine-deep" : "border-line-strong bg-surface hover:bg-sunken")}>{TITLE[t]}</Link>))}</nav>
      {body}
    </>
  );
}
