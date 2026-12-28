"use client";

import { useEffect, useRef, useState } from "react";
import { saveLabPlace, saveLabTest, saveReferrer } from "@/app/actions/lab";
import type { LabDoctor, LabPlace, LabReferrer, LabTest } from "@/lib/lab/data";
import { ActionForm, field, label } from "@/components/platform/action-form";
import { Panel } from "@/components/ui/primitives";
import { cn } from "@/lib/cn";

const npr = (n: number) => `Rs. ${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const has = (text: string, q: string) => q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => text.toLowerCase().includes(w));
const InUse = ({ on }: { on: boolean }) => <label className="flex items-center gap-2"><input type="checkbox" name="is_active" defaultChecked={on} />In use</label>;
const Off = () => <span className="ml-2 rounded-full bg-sunken px-2 py-0.5 text-xs text-ink-soft">Not in use</span>;

function TestFields({ t }: { t?: LabTest }) {
  const was = t?.outsourced ?? false;
  const [out, setOut] = useState(was);
  const where = useRef<HTMLSelectElement>(null);
  // Adding a test clears the form, so the next one starts at "Our lab" again.
  useEffect(() => {
    const form = where.current?.form, back = () => setOut(was);
    form?.addEventListener("reset", back);
    return () => form?.removeEventListener("reset", back);
  }, [was]);
  return (
    <>
      {t ? <input type="hidden" name="id" value={t.id} /> : null}
      <label className="block"><span className={label}>Test name</span><input name="name" required maxLength={120} defaultValue={t?.name} placeholder="e.g. Random Blood Sugar" className={field} /></label>
      <label className="block"><span className={label}>Rate (Rs.)</span><input name="price" required inputMode="decimal" defaultValue={t?.price ?? ""} className={field} /></label>
      <label className="block"><span className={label}>Done in</span><select ref={where} name="where" value={out ? "outsource" : "lab"} onChange={(e) => setOut(e.target.value === "outsource")} className={field}><option value="lab">Our lab</option><option value="outsource">Outsource lab</option></select></label>
      {out ? <label className="block"><span className={label}>Outsource lab name (optional)</span><input name="outsource_lab" maxLength={120} defaultValue={t?.outsourceLab ?? ""} className={field} /></label> : null}
      {t ? <InUse on={t.active} /> : null}
    </>
  );
}

export function LabTestList({ tests }: { tests: LabTest[] }) {
  const [q, setQ] = useState("");
  const shown = tests.filter((t) => has(`${t.name} ${t.outsourceLab ?? ""}`, q));
  return (
    <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[1fr_22rem]">
      <Panel title="Tests and rates" aside={<span className="text-sm text-ink-soft">{tests.length}</span>} flush>
        <div className="border-b border-line p-3"><input value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search tests" placeholder="Search tests" className={field} /></div>
        {shown.length === 0 ? <p className="px-5 py-4 text-ink-soft">{tests.length ? "No test with that name." : "No tests yet. Add the first one with its rate."}</p> : (
          <ul className="divide-y divide-line">{shown.map((t) => (
            <li key={t.id}><details><summary className="flex cursor-pointer justify-between gap-3 px-5 py-2.5 hover:bg-sunken">
              <span className={cn(!t.active && "text-ink-faint")}>{t.name}{t.outsourced ? <span className="text-sm text-ink-soft"> (outsource{t.outsourceLab ? `: ${t.outsourceLab}` : ""})</span> : null}{t.active ? null : <Off />}</span><span className="tabular-nums">{npr(t.price)}</span></summary>
              <div className="bg-sunken px-5 py-4"><ActionForm key={JSON.stringify(t)} action={saveLabTest} submitLabel="Save test" resetOnSuccess={false}><TestFields t={t} /></ActionForm><p className="mt-2 text-sm text-ink-soft">A new rate applies to new bills only.</p></div></details></li>))}</ul>)}
      </Panel>
      <Panel title="Add a test"><ActionForm action={saveLabTest} submitLabel="Add test"><TestFields /></ActionForm></Panel>
    </div>
  );
}

function ReferrerFields({ r }: { r?: LabReferrer }) {
  return (
    <>
      {r ? <input type="hidden" name="id" value={r.id} /> : null}
      <label className="block"><span className={label}>Doctor&apos;s name</span><input name="name" required maxLength={120} defaultValue={r?.name} placeholder="Dr. Full Name" className={field} /></label>
      <label className="block"><span className={label}>Number</span><input name="phone" required type="tel" defaultValue={r?.phone} placeholder="98XXXXXXXX" className={field} /></label>
      <label className="block"><span className={label}>Clinic or hospital (optional)</span><input name="organisation" maxLength={120} defaultValue={r?.organisation ?? ""} className={field} /></label>
      <label className="block"><span className={label}>Address (optional)</span><input name="address" maxLength={200} defaultValue={r?.address ?? ""} className={field} /></label>
      <label className="block"><span className={label}>Email (optional)</span><input name="email" type="email" maxLength={120} defaultValue={r?.email ?? ""} className={field} /></label>
      <label className="block"><span className={label}>Note (optional)</span><input name="note" maxLength={200} defaultValue={r?.note ?? ""} className={field} /></label>
      {r ? <InUse on={r.active} /> : null}
    </>
  );
}

export function LabReferralLists({ doctors, referrers, places }: { doctors: LabDoctor[]; referrers: LabReferrer[]; places: LabPlace[] }) {
  const [q, setQ] = useState("");
  const shown = referrers.filter((r) => has(`${r.name} ${r.phone} ${r.organisation ?? ""}`, q));
  return (
    <div className="space-y-6">
      <Panel title="Our doctors" aside={<span className="text-sm text-ink-soft">{doctors.length}</span>}>
        <p className="text-sm text-ink-soft">Your clinic&apos;s own doctors are always in the bill&apos;s &quot;Referred by&quot; list. No need to add them below.</p>
        {doctors.length ? <ul className="mt-3 divide-y divide-line">{doctors.map((d) => <li key={d.id} className="flex justify-between gap-3 py-2"><span>{d.name}</span><span className="text-ink-soft">{d.specialty}</span></li>)}</ul>
          : <p className="mt-3 text-ink-soft">No doctors in the clinic yet. The clinic admin adds them in Admin.</p>}
      </Panel>
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[1fr_22rem]">
        <Panel title="Other referrals" aside={<span className="text-sm text-ink-soft">{referrers.length}</span>} flush>
          <div className="border-b border-line p-3"><input value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search referrals" placeholder="Search by name or number" className={field} /></div>
          {shown.length === 0 ? <p className="px-5 py-4 text-ink-soft">{referrers.length ? "Nobody with that name or number." : "No referrals yet. Add the first doctor."}</p> : (
            <ul className="divide-y divide-line">{shown.map((r) => (
              <li key={r.id}><details><summary className="flex cursor-pointer justify-between gap-3 px-5 py-2.5 hover:bg-sunken">
                <span className={cn(!r.active && "text-ink-faint")}>{r.name}{r.organisation ? <span className="text-sm text-ink-soft">, {r.organisation}</span> : null}{r.active ? null : <Off />}</span><span className="tabular-nums">{r.phone}</span></summary>
                <div className="bg-sunken px-5 py-4"><ActionForm key={JSON.stringify(r)} action={saveReferrer} submitLabel="Save referral" resetOnSuccess={false}><ReferrerFields r={r} /></ActionForm></div></details></li>))}</ul>)}
        </Panel>
        <Panel title="Add a referral"><ActionForm action={saveReferrer} submitLabel="Add referral"><ReferrerFields /></ActionForm></Panel>
      </div>
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-2">{([["centre", "Collection centres", "Main is the clinic itself and is always there."], ["agent", "Sample collection agents", "People who bring samples in."]] as const).map(([kind, title, hint]) => (
        <Panel key={kind} title={title}>
          <p className="mb-3 text-sm text-ink-soft">{hint}</p>
          <ul className="mb-4 divide-y divide-line">{places.filter((x) => x.kind === kind).map((x) => (
            <li key={x.id}><details><summary className="flex cursor-pointer justify-between gap-3 py-2"><span className={cn(!x.active && "text-ink-faint")}>{x.name}{x.active ? null : <Off />}</span><span>{x.phone}</span></summary>
              <ActionForm key={JSON.stringify(x)} action={saveLabPlace} submitLabel="Save" resetOnSuccess={false} className="pb-4"><input type="hidden" name="id" value={x.id} /><PlaceFields kind={kind} x={x} /></ActionForm></details></li>))}</ul>
          <ActionForm action={saveLabPlace} submitLabel={kind === "centre" ? "Add centre" : "Add agent"} tone="secondary"><PlaceFields kind={kind} /></ActionForm>
        </Panel>))}</div>
    </div>
  );
}
function PlaceFields({ kind, x }: { kind: "centre" | "agent"; x?: LabPlace }) {
  return (
    <>
      <input type="hidden" name="kind" value={kind} />
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block"><span className={label}>Name</span><input name="name" required maxLength={80} defaultValue={x?.name} className={field} /></label>
        <label className="block"><span className={label}>Number (optional)</span><input name="phone" type="tel" defaultValue={x?.phone ?? ""} className={field} /></label>
      </div>
      {x ? <InUse on={x.active} /> : null}
    </>
  );
}
