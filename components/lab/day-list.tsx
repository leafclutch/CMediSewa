"use client";

import { useState } from "react";
import Link from "next/link";
import type { LabRow } from "@/lib/lab/data";
import { cn } from "@/lib/cn";

const npr = (n: number) => `Rs. ${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const time = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { timeZone: "Asia/Kathmandu", hour: "numeric", minute: "2-digit" });
const TABS = [["all", "All"], ["due", "Due"], ["paid", "Paid"], ["void", "Void"]] as const;
const kind = (r: LabRow) => (r.status === "void" ? "void" : r.due > 0 ? "due" : "paid");
const CHIP = { due: "bg-warn-tint text-warn", paid: "bg-ok-tint text-ok", void: "bg-sunken text-ink-soft" } as const;

/** One day's lab bills: search in the page, filter by what is owed, open to print or collect. */
export function LabDayList({ rows }: { rows: LabRow[] }) {
  const [q, setQ] = useState(""), [tab, setTab] = useState<(typeof TABS)[number][0]>("all"), [newest, setNewest] = useState(false);
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const found = rows.filter((r) => { const t = `#${r.labNo} L${r.dayNo} ${r.invoiceNo} ${r.title ?? ""} ${r.patient} ${r.mrn} ${r.referredBy} ${r.tests.join(" ")}`.toLowerCase(); return words.every((w) => t.includes(w)); });
  const shown = found.filter((r) => tab === "all" || kind(r) === tab);
  if (newest) shown.reverse();
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <input value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search in page" placeholder="Search in page" className="w-full max-w-xs rounded-control border border-line-strong bg-surface px-3 py-2" />
        <label className="text-sm text-ink-soft">Sort by <select value={newest ? "new" : "old"} onChange={(e) => setNewest(e.target.value === "new")} className="rounded-control border border-line-strong bg-surface px-2 py-1.5 text-ink"><option value="old">Oldest first</option><option value="new">Newest first</option></select></label>
      </div>
      <div className="flex flex-wrap gap-1 border-b border-line" role="group" aria-label="Show">{TABS.map(([v, l]) => (
        <button key={v} type="button" aria-pressed={tab === v} onClick={() => setTab(v)} className={cn("border-b-2 px-3 py-2", tab === v ? "border-pine font-medium text-pine-deep" : "border-transparent text-ink-soft")}>{l} <span className="tabular-nums">{v === "all" ? found.length : found.filter((r) => kind(r) === v).length}</span></button>))}</div>
      {shown.length === 0 ? <p className="py-4 text-ink-soft">{rows.length ? "Nothing matches." : "No lab bills on this day."}</p> : (
        <div className="overflow-x-auto rounded-panel border border-line bg-surface">
          <table className="w-full min-w-[56rem] text-left text-[0.95rem]">
            <thead className="border-b border-line text-sm text-ink-soft"><tr>{["ID", "Time", "Patient", "Referred by", "Tests", "Centre", "Status", ""].map((h, i) => <th key={i} className="px-4 py-2.5 font-medium">{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">{shown.map((r) => (
              <tr key={r.invoiceId} className="align-top">
                <td className="px-4 py-3 tabular-nums">#{r.labNo}<span className="block text-sm text-ink-soft">L{r.dayNo}</span></td>
                <td className="whitespace-nowrap px-4 py-3">{time(r.at)}</td>
                <td className="px-4 py-3">{r.title ? `${r.title} ` : ""}{r.patient}<span className="block text-sm text-ink-soft">{r.age} / {r.sex}, MRN {r.mrn}</span></td>
                <td className="px-4 py-3">{r.referredBy}</td>
                <td className="max-w-64 px-4 py-3"><span className="line-clamp-2" title={r.tests.join(", ")}>{r.tests.join(", ")}</span></td>
                <td className="px-4 py-3">{r.centre}</td>
                <td className="px-4 py-3"><span className={cn("inline-flex whitespace-nowrap rounded-full px-2.5 py-0.5 text-sm font-medium", CHIP[kind(r)])}>{r.status === "void" ? "Void" : r.due > 0 ? `Due: ${npr(r.due)}` : "Paid"}</span></td>
                <td className="px-4 py-3"><Link href={`/employee/lab/bills/${r.invoiceId}`} className="text-pine hover:underline">View</Link></td>
              </tr>))}</tbody>
          </table>
        </div>)}
    </div>
  );
}
