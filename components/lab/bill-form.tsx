"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createLabBill, findLabPatients, saveLabPlace, saveReferrer } from "@/app/actions/lab";
import type { LabDoctor, LabPlace, LabReferrer, LabTest } from "@/lib/lab/data";
import type { PatientLite } from "@/lib/desk/data";
import { Button } from "@/components/ui/primitives";
import { cn } from "@/lib/cn";

const field = "w-full rounded-control border border-line-strong bg-surface px-3 py-2 text-ink placeholder:text-ink-faint";
const lbl = "mb-1 block text-sm font-medium";
const small = "rounded-control border border-line-strong bg-surface px-3 py-2 text-sm hover:bg-sunken";
const npr = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 2 });
const r2 = (n: number) => Math.round(n * 100) / 100;
const TITLES = ["Mr.", "Mrs.", "Ms.", "Miss", "Master", "Baby", "Dr."];
const TITLE_SEX: Record<string, string> = { "Mr.": "male", Master: "male", "Mrs.": "female", "Ms.": "female", Miss: "female" };
const MODES = [["cash", "Cash"], ["esewa", "eSewa"], ["khalti", "Khalti"], ["fonepay", "Fonepay"], ["bank_transfer", "Bank transfer"], ["card", "Card"], ["other", "Other"]] as const;
const EMPTY = { title: "", first: "", last: "", sex: "", years: "", months: "", days: "", phone: "", email: "", address: "", nationalId: "" };
const EXTRAS = [["email", "Email"], ["address", "Address"], ["nationalId", "National ID"], ["history", "Patient history"]] as const;
type Extra = (typeof EXTRAS)[number][0];

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <section className="grid grid-cols-1 gap-3 sm:grid-cols-[2rem_1fr] sm:gap-4">
      <span aria-hidden className="hidden size-8 place-items-center rounded-control border border-line-strong text-sm font-semibold sm:grid">{n}</span>
      <div className="min-w-0 space-y-4"><h2 className="text-lg font-semibold">{title}</h2>{children}</div>
    </section>
  );
}

/** Add a referrer, centre or agent without leaving the bill; it is chosen at once. */
function QuickAdd({ kind, onDone, onClose }: { kind: "referrer" | "centre" | "agent"; onDone: (id: string, name: string, phone: string) => void; onClose: () => void }) {
  const [name, setName] = useState(""), [phone, setPhone] = useState(""), [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.focus(), []);
  const what = kind === "referrer" ? "Doctor's name" : kind === "centre" ? "Centre name" : "Agent name";
  const add = () => start(async () => {
    const fd = new FormData(); fd.set("name", name); fd.set("phone", phone); fd.set("kind", kind);
    const r = await (kind === "referrer" ? saveReferrer(fd) : saveLabPlace(fd));
    if (r.ok) onDone(r.id, r.name, phone); else setError(r.error);
  });
  const onKey = (e: React.KeyboardEvent) => { if (e.key === "Enter") { e.preventDefault(); add(); } if (e.key === "Escape") onClose(); };
  return (
    <div className="mt-2 space-y-2 rounded-control border border-line bg-sunken p-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <label><span className="block text-xs text-ink-soft">{what}</span><input ref={first} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} onKeyDown={onKey} className={field} placeholder={kind === "referrer" ? "Dr. Full Name" : ""} /></label>
        <label><span className="block text-xs text-ink-soft">{kind === "referrer" ? "Number" : "Number (optional)"}</span><input value={phone} type="tel" onChange={(e) => setPhone(e.target.value)} onKeyDown={onKey} className={field} /></label>
      </div>
      {error ? <p role="alert" className="text-sm text-alert">{error}</p> : null}
      <div className="flex gap-2"><Button type="button" disabled={pending} onClick={add}>{pending ? "Adding…" : "Add"}</Button><Button type="button" tone="quiet" onClick={onClose}>Cancel</Button></div>
    </div>
  );
}

export function LabBillForm({ tests, doctors, referrers: refs, places: pls, canEditTests }: { tests: LabTest[]; doctors: LabDoctor[]; referrers: LabReferrer[]; places: LabPlace[]; canEditTests: boolean }) {
  const router = useRouter();
  const key = useRef(crypto.randomUUID());
  const [p, setP] = useState(EMPTY);
  const [chosen, setChosen] = useState<PatientLite | null>(null);
  const [found, setFound] = useState<PatientLite[] | null>(null);
  const [open, setOpen] = useState<Extra[]>([]);
  const [history, setHistory] = useState(""), [online, setOnline] = useState(false);
  const [referrers, setReferrers] = useState(refs.map((r) => ({ id: r.id, name: r.name, phone: r.phone, organisation: r.organisation })));
  const [places, setPlaces] = useState(pls.map((x) => ({ id: x.id, kind: x.kind as string, name: x.name })));
  const [referrer, setReferrer] = useState(""), [centre, setCentre] = useState(""), [agent, setAgent] = useState("");
  const [adding, setAdding] = useState<"referrer" | "centre" | "agent" | null>(null);
  const [group, setGroup] = useState<"lab" | "outsource">("lab");
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<LabTest[]>([]);
  const [disc, setDisc] = useState(""), [pct, setPct] = useState(false);
  const [received, setReceived] = useState(""), [mode, setMode] = useState("cash"), [remarks, setRemarks] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [searching, search] = useTransition();
  const set = (k: keyof typeof EMPTY, v: string) => setP((x) => ({ ...x, [k]: v }));

  const total = r2(picked.reduce((a, t) => a + t.price, 0));
  const discount = r2(pct ? total * (Number(disc) || 0) / 100 : Number(disc) || 0);
  const net = r2(total - discount), balance = r2(net - (Number(received) || 0));
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const inGroup = tests.filter((t) => t.outsourced === (group === "outsource"));
  const matches = inGroup.filter((t) => words.every((w) => t.name.toLowerCase().includes(w)) && !picked.some((x) => x.id === t.id));

  const find = () => {
    if (p.phone.trim().length < 2) { setFound(null); return; }
    search(async () => { try { setFound(await findLabPatients(p.phone)); } catch { setError("Couldn't search. Check the connection and try again."); } });
  };
  const addTest = (t: LabTest) => { setPicked((x) => (x.some((y) => y.id === t.id) ? x : [...x, t])); setQ(""); };

  return (
    <form className="space-y-8" onChange={() => setError(null)} onSubmit={(e) => {
      e.preventDefault(); setError(null);
      start(async () => {
        const r = await createLabBill({
          idempotencyKey: key.current, patientId: chosen?.id ?? null, patient: chosen ? { ...EMPTY, email: p.email, address: p.address, nationalId: p.nationalId } : p,
          referrer, centreId: centre, agentId: agent, onlineReport: online, history, remarks, tests: picked.map((t) => t.id), total, discount, received: Number(received || 0), mode,
        });
        if (r.ok) router.push(`/employee/lab/bills/${r.id}`); else setError(r.error);
      });
    }}>
      <Step n={1} title="Patient details">
        {chosen ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-control border border-pine bg-pine-tint px-4 py-3">
            <p><span className="font-semibold">{chosen.full_name}</span> <span className="text-sm text-ink-soft">{chosen.age} / {chosen.sex}, MRN {chosen.mrn}{chosen.phone ? `, ${chosen.phone}` : ""}</span></p>
            <button type="button" className="text-pine hover:underline" onClick={() => setChosen(null)}>Change patient</button>
          </div>
        ) : (
          <>
            <div className="max-w-xl">
              <label className="block"><span className={lbl}>Mobile number</span>
                <span className="flex"><span className="grid place-items-center rounded-l-control border border-r-0 border-line-strong bg-sunken px-3 text-ink-soft">+977</span>
                  <input value={p.phone} type="tel" autoFocus autoComplete="off" onChange={(e) => { set("phone", e.target.value); setFound(null); }}
                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); find(); } }} placeholder="98XXXXXXXX" className={cn(field, "rounded-none")} />
                  <button type="button" onClick={find} disabled={searching} className="rounded-r-control border border-l-0 border-line-strong px-4 text-pine hover:bg-sunken">{searching ? "…" : "Search"}</button></span></label>
              {found ? found.length ? (
                <ul aria-label="Patients found" className="mt-2 divide-y divide-line rounded-control border border-line bg-surface">{found.map((x) => (
                  <li key={x.id}><button type="button" className="w-full px-3 py-2 text-left hover:bg-pine-tint" onClick={() => { setChosen(x); setFound(null); }}>
                    {x.full_name} <span className="text-sm text-ink-soft">{x.age} / {x.sex}, MRN {x.mrn}{x.phone ? `, ${x.phone}` : ""}</span></button></li>))}</ul>
              ) : <p role="status" className="mt-2 text-sm text-ink-soft">No patient with that number. Fill in the details to add them.</p> : null}
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[7rem_1fr_1fr]">
              <label className="block"><span className={lbl}>Title*</span><select value={p.title} onChange={(e) => { const t = e.target.value; setP((x) => ({ ...x, title: t, sex: TITLE_SEX[t] ?? x.sex })); }} className={field}>
                <option value=""></option>{TITLES.map((t) => <option key={t}>{t}</option>)}</select></label>
              <label className="block"><span className={lbl}>First name*</span><input value={p.first} maxLength={60} onChange={(e) => set("first", e.target.value)} className={field} /></label>
              <label className="block"><span className={lbl}>Last name</span><input value={p.last} maxLength={59} onChange={(e) => set("last", e.target.value)} className={field} /></label>
            </div>
            <div className="flex flex-wrap gap-x-10 gap-y-4">
              <fieldset><legend className={lbl}>Sex*</legend><div className="flex gap-2">{[["male", "Male"], ["female", "Female"], ["other", "Other"]].map(([v, l]) => (
                <label key={v} className={cn("cursor-pointer rounded-control border px-4 py-2 has-focus-visible:outline-2 has-focus-visible:outline-pine", p.sex === v ? "border-pine bg-pine-tint font-medium text-pine-deep" : "border-line-strong")}>
                  <input type="radio" name="sex" className="sr-only" checked={p.sex === v} onChange={() => set("sex", v!)} />{l}</label>))}</div></fieldset>
              <fieldset><legend className={lbl}>Age*</legend><div className="flex gap-2">{([["years", "Years"], ["months", "Months"], ["days", "Days"]] as const).map(([k, l]) => (
                <input key={k} aria-label={l} placeholder={l} inputMode="numeric" maxLength={3} value={p[k]} onChange={(e) => set(k, e.target.value)} className={cn(field, "w-24")} />))}</div></fieldset>
            </div>
          </>
        )}
        <label className="flex items-center gap-2"><input type="checkbox" checked={online} onChange={(e) => setOnline(e.target.checked)} />Online report requested</label>
        <div className="flex flex-wrap gap-2">{EXTRAS.filter(([k]) => !open.includes(k)).map(([k, l]) => (
          <button key={k} type="button" onClick={() => setOpen([...open, k])} className="rounded-full border border-dashed border-line-strong px-3 py-1 text-sm hover:bg-sunken">+ {l}</button>))}</div>
        {open.length ? <div className="grid gap-3 sm:grid-cols-2">{EXTRAS.filter(([k]) => open.includes(k)).map(([k, l]) => (
          <label key={k} className={cn("block", k === "history" && "sm:col-span-2")}><span className={lbl}>{l}</span>
            {k === "history" ? <textarea value={history} rows={3} maxLength={1000} onChange={(e) => setHistory(e.target.value)} className={field} />
              : <input value={p[k]} type={k === "email" ? "email" : "text"} maxLength={k === "address" ? 200 : k === "email" ? 120 : 40} onChange={(e) => set(k, e.target.value)} className={field} />}</label>))}
          {chosen ? <p className="text-sm text-ink-soft sm:col-span-2">For a patient already on file, these only fill in what is missing.</p> : null}</div> : null}
      </Step>

      <Step n={2} title="Case details">
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1.6fr_1fr_1fr]">
          <div>
            <label className="block"><span className={lbl}>Referred by*</span><select value={referrer} onChange={(e) => setReferrer(e.target.value)} className={field}>
              <option value="">Choose</option><option value="self">Self (nobody referred)</option>
              {doctors.length ? <optgroup label="Our doctors">{doctors.map((d) => <option key={d.id} value={`doctor:${d.id}`}>{d.name}{d.specialty ? `, ${d.specialty}` : ""}</option>)}</optgroup> : null}
              {referrers.length ? <optgroup label="Other referrals">{referrers.map((r) => <option key={r.id} value={r.id}>{r.name}{r.organisation ? `, ${r.organisation}` : ""} ({r.phone})</option>)}</optgroup> : null}</select></label>
            <div className="mt-1.5 flex gap-4 text-sm"><button type="button" className="text-pine hover:underline" onClick={() => setAdding("referrer")}>+ Add new</button><Link href="/employee/lab?tab=referrals" className="text-pine hover:underline">Manage referrers</Link></div>
            {adding === "referrer" ? <QuickAdd kind="referrer" onClose={() => setAdding(null)} onDone={(id, name, phone) => { setReferrers((x) => [...x, { id, name, phone, organisation: null }].sort((a, b) => a.name.localeCompare(b.name))); setReferrer(id); setAdding(null); }} /> : null}
          </div>
          {([["centre", "Collection centre*", centre, setCentre, "Main"], ["agent", "Sample collection agent", agent, setAgent, ""]] as const).map(([kind, title, value, setValue, none]) => (
            <div key={kind}>
              <label className="block"><span className={lbl}>{title}</span><select value={value} onChange={(e) => setValue(e.target.value)} className={field}>
                <option value="">{none}</option>{places.filter((x) => x.kind === kind).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
              <button type="button" className="mt-1.5 text-sm text-pine hover:underline" onClick={() => setAdding(kind)}>+ Add new</button>
              {adding === kind ? <QuickAdd kind={kind} onClose={() => setAdding(null)} onDone={(id, name) => { setPlaces((x) => [...x, { id, kind, name }]); setValue(id); setAdding(null); }} /> : null}
            </div>))}
        </div>

        <div className="flex gap-3" role="group" aria-label="Where the test is done">{([["lab", "Lab"], ["outsource", "Outsource lab"]] as const).map(([v, l]) => (
          <button key={v} type="button" aria-pressed={group === v} onClick={() => { setGroup(v); setQ(""); }}
            className={cn("rounded-control border px-5 py-3 font-medium", group === v ? "border-pine bg-pine-tint text-pine-deep" : "border-line-strong hover:bg-sunken")}>{l}</button>))}</div>
        <div className="rounded-panel border border-line bg-surface p-4">
          {inGroup.length === 0 ? (
            <p className="text-ink-soft">No {group === "lab" ? "lab" : "outsource"} tests yet. {canEditTests ? <Link href="/employee/lab?tab=tests" className="text-pine hover:underline">Add tests and rates</Link> : "Ask the clinic admin to add tests and rates."}</p>
          ) : (
            <>
              <input value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search tests" placeholder="Search tests by name" className={field}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (q && matches[0]) addTest(matches[0]); } }} />
              <ul aria-label="Tests to choose" className="mt-2 max-h-56 divide-y divide-line overflow-y-auto">{matches.map((t) => (
                <li key={t.id}><button type="button" onClick={() => addTest(t)} className="flex w-full justify-between gap-3 px-2 py-2 text-left hover:bg-pine-tint">
                  <span>{t.name}{t.outsourceLab ? <span className="text-sm text-ink-soft">, {t.outsourceLab}</span> : null}</span><span className="tabular-nums">Rs. {npr(t.price)}</span></button></li>))}
                {matches.length === 0 ? <li className="px-2 py-2 text-ink-soft">{q ? "No test with that name." : "Every test here is on the bill."}</li> : null}</ul>
            </>
          )}
        </div>
      </Step>

      <section className="grid grid-cols-1 gap-6 rounded-panel border border-line bg-surface p-5 lg:grid-cols-2">
        <div className="min-w-0"><h2 className="mb-3 font-semibold">Payment details</h2>
          {picked.length === 0 ? <p className="text-ink-soft">Choose the tests above.</p> : (
            <ul aria-label="Tests on this bill" className="divide-y divide-line">{picked.map((t) => (
              <li key={t.id} className="flex items-center justify-between gap-3 py-1.5"><span className="min-w-0">{t.name}{t.outsourced ? <span className="text-sm text-ink-soft"> (outsource)</span> : null}</span>
                <span className="flex shrink-0 items-center gap-2 tabular-nums">Rs. {npr(t.price)}<button type="button" aria-label={`Remove ${t.name}`} className="px-2 text-ink-faint hover:text-alert" onClick={() => setPicked(picked.filter((x) => x.id !== t.id))}>×</button></span></li>))}</ul>)}
        </div>
        <div className="grid grid-cols-[8.5rem_minmax(0,1fr)] items-center gap-x-4 gap-y-3 self-start">
          <span className="text-right">Total: Rs.</span><output className="text-lg font-semibold tabular-nums">{npr(total)}</output>
          <label htmlFor="lab-disc" className="text-right">Discount:</label>
          <span className="flex gap-2"><input id="lab-disc" inputMode="decimal" value={disc} placeholder="0" onChange={(e) => setDisc(e.target.value)} className={field} />
            <button type="button" aria-pressed={pct} aria-label="Discount as a percentage" onClick={() => setPct(!pct)} className={cn(small, "w-14 shrink-0", pct && "border-pine bg-pine-tint font-semibold text-pine-deep")}>{pct ? "%" : "Rs."}</button></span>
          {pct && discount > 0 ? <span className="col-start-2 text-sm text-ink-soft">Rs. {npr(discount)} off</span> : null}
          <label htmlFor="lab-paid" className="text-right">Amount received:</label>
          <span className="flex gap-2"><input id="lab-paid" inputMode="decimal" value={received} placeholder="0" onChange={(e) => setReceived(e.target.value)} className={field} />
            <button type="button" onClick={() => { setReceived(String(Math.max(0, net))); setError(null); }} className={cn(small, "shrink-0")}>Full</button></span>
          <span className={cn("text-right", balance !== 0 && "text-alert")}>Balance: Rs.</span><output aria-label="Balance" className={cn("font-semibold tabular-nums", balance !== 0 && "text-alert")}>{npr(balance)}</output>
          <label htmlFor="lab-mode" className="text-right">Mode:</label><select id="lab-mode" value={mode} onChange={(e) => setMode(e.target.value)} className={field}>{MODES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          <label htmlFor="lab-remarks" className="text-right">Remarks:</label><input id="lab-remarks" value={remarks} maxLength={300} onChange={(e) => setRemarks(e.target.value)} className={field} />
        </div>
      </section>
      {error ? <p role="alert" className="rounded-control bg-alert-tint px-3 py-2 text-alert">{error}</p> : null}
      <Button type="submit" disabled={pending} className="min-w-32">{pending ? "Creating…" : "Create"}</Button>
    </form>
  );
}
