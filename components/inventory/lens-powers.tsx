"use client";

import { memo, useCallback, useMemo, useState, type Dispatch, type SetStateAction } from "react";
import { comparePowers, formatPower, MAX_POWERS, parsePower, powerKey, powerRange, variantPower } from "@/lib/inventory/lens-power";
import type { OpticalVariantRow } from "@/lib/inventory/data";
import { Button } from "@/components/ui/primitives";
import { cn } from "@/lib/cn";

const small = "w-full rounded-control border border-line-strong bg-surface px-2.5 py-1.5 text-sm text-ink placeholder:text-ink-faint";

export type PowerRow = {
  key: string; item_id: string | null; sph: string; cyl: string; add: string; reorder_level: string; barcode: string; sku: string; thickness: string;
  is_active: boolean; showSpecs: boolean; /** The saved name, shown when no power could be read from it. */ unread: string | null;
  lens_index: string; lens_coating: string;
};

let seq = 0;
export const blankPower = (sph = "", cyl = "", add = ""): PowerRow => ({
  key: `p${++seq}`, item_id: null, sph, cyl, add, reorder_level: "", barcode: "", sku: "", thickness: "", is_active: true, showSpecs: false, unread: null, lens_index: "", lens_coating: "",
});
export function savedPower(v: OpticalVariantRow): PowerRow {
  const p = variantPower(v);
  return {
    key: v.item_id, item_id: v.item_id, sph: p ? formatPower(p.sph) : "", cyl: p ? formatPower(p.cyl) : "", add: p?.add ? formatPower(p.add) : "",
    reorder_level: v.reorder_level === null ? "" : String(v.reorder_level), barcode: v.barcode ?? "", sku: v.sku ?? "", thickness: v.thickness_mm === null ? "" : String(v.thickness_mm),
    is_active: v.is_active, showSpecs: false, unread: p ? null : v.variant_label, lens_index: v.lens_index ?? "", lens_coating: v.lens_coating ?? "",
  };
}
export const isEmptyPower = (r: PowerRow) => !r.item_id && ![r.sph, r.cyl, r.add, r.barcode, r.reorder_level, r.sku, r.thickness].some((x) => x.trim());

const cols = (withAdd: boolean) => (withAdd ? "sm:grid-cols-[1fr_1fr_1fr_1fr_1.6fr_6rem]" : "sm:grid-cols-[1fr_1fr_1fr_1.6fr_6rem]");

/** SPH, CYL (and ADD) of a lens, one row per packet power, with a range generator. */
export function LensPowers({ rows, setRows, withAdd, unitName }: { rows: PowerRow[]; setRows: Dispatch<SetStateAction<PowerRow[]>>; withAdd: boolean; unitName: string }) {
  const patch = useCallback((key: string, p: Partial<PowerRow>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...p } : r))), [setRows]);
  const remove = useCallback((key: string) => setRows((rs) => (rs.length > 1 ? rs.filter((r) => r.key !== key) : [blankPower()])), [setRows]);
  return (
    <>
      <RangeGenerator rows={rows} setRows={setRows} withAdd={withAdd} />
      <div className={cn("hidden gap-2 px-1 text-xs text-ink-faint sm:grid", cols(withAdd))}>
        <span>SPH</span><span>CYL</span>{withAdd ? <span>ADD</span> : null}<span>Reorder at ({unitName})</span><span>Barcode (optional)</span><span />
      </div>
      <div className="max-h-[32rem] space-y-2 overflow-y-auto pr-1">
        {rows.map((r, i) => <PowerLine key={r.key} row={r} n={i + 1} withAdd={withAdd} patch={patch} remove={remove} />)}
      </div>
      <button type="button" className="text-sm font-medium text-pine hover:underline" onClick={() => setRows((rs) => [...rs, blankPower()])}>+ Add power</button>
    </>
  );
}

const PowerLine = memo(function PowerLine({ row: r, n, withAdd, patch, remove }: {
  row: PowerRow; n: number; withAdd: boolean; patch: (key: string, p: Partial<PowerRow>) => void; remove: (key: string) => void;
}) {
  // Written the packet's way once you leave the box: -1.5 becomes -1.50.
  const tidy = (field: "sph" | "cyl" | "add") => { const v = parsePower(r[field]); if (v !== null) patch(r.key, { [field]: formatPower(v) }); };
  const power = (field: "sph" | "cyl" | "add", placeholder: string) => (
    <label className="block"><span className="mb-0.5 block text-xs text-ink-soft sm:hidden">{field.toUpperCase()}</span>
      <input value={r[field]} onChange={(e) => patch(r.key, { [field]: e.target.value })} onBlur={() => tidy(field)} placeholder={placeholder}
        aria-label={`${field.toUpperCase()} #${n}`} className={cn(small, "tabular-nums")} /></label>
  );
  return (
    <div className={cn("rounded-control border border-line p-2.5 sm:border-0 sm:p-0", !r.is_active && "opacity-60")}>
      <div className={cn("grid grid-cols-2 gap-2", cols(withAdd))}>
        {power("sph", "-1.00")}{power("cyl", "0.00")}{withAdd ? power("add", "+2.00") : null}
        <label className="block"><span className="mb-0.5 block text-xs text-ink-soft sm:hidden">Reorder at</span>
          <input value={r.reorder_level} onChange={(e) => patch(r.key, { reorder_level: e.target.value })} inputMode="decimal" placeholder="Optional" aria-label={`Reorder level #${n}`} className={small} /></label>
        <label className="block"><span className="mb-0.5 block text-xs text-ink-soft sm:hidden">Barcode</span>
          <input value={r.barcode} onChange={(e) => patch(r.key, { barcode: e.target.value })} placeholder="Scan or type" aria-label={`Barcode #${n}`} className={small} /></label>
        <div className="col-span-2 flex items-center justify-end gap-2 sm:col-span-1">
          <button type="button" className="text-xs text-pine hover:underline" onClick={() => patch(r.key, { showSpecs: !r.showSpecs })}>{r.showSpecs ? "Hide" : "Specs"}</button>
          {r.item_id ? (
            <label className="flex items-center gap-1 text-xs text-ink-soft"><input type="checkbox" checked={r.is_active} onChange={(e) => patch(r.key, { is_active: e.target.checked })} />Active</label>
          ) : (
            <button type="button" aria-label={`Remove power #${n}`} className="px-1.5 text-ink-faint hover:text-alert" onClick={() => remove(r.key)}>×</button>
          )}
        </div>
      </div>
      {r.unread ? <p className="mt-1 text-xs text-warn">Saved before as “{r.unread}”. Enter its SPH and CYL from the packet.</p> : null}
      {r.showSpecs ? (
        <div className="mt-2 grid gap-2 rounded-control bg-sunken/50 p-2.5 sm:grid-cols-3">
          <label className="block"><span className="mb-0.5 block text-xs text-ink-soft">Thickness, mm (T on the packet)</span>
            <input value={r.thickness} onChange={(e) => patch(r.key, { thickness: e.target.value })} inputMode="decimal" placeholder="e.g. 1.60" className={small} /></label>
          <label className="block"><span className="mb-0.5 block text-xs text-ink-soft">SKU (optional)</span>
            <input value={r.sku} onChange={(e) => patch(r.key, { sku: e.target.value })} placeholder="Optional" className={small} /></label>
        </div>
      ) : null}
    </div>
  );
});

function RangeGenerator({ rows, setRows, withAdd }: { rows: PowerRow[]; setRows: Dispatch<SetStateAction<PowerRow[]>>; withAdd: boolean }) {
  const [r, setR] = useState({ sphFrom: "0.00", sphTo: "-4.00", cylFrom: "0.00", cylTo: "0.00", addFrom: "+1.00", addTo: "+3.00", step: "0.25" });
  const [note, setNote] = useState<string | null>(null);
  const set = (p: Partial<typeof r>) => { setR({ ...r, ...p }); setNote(null); };
  const range = powerRange(withAdd ? r : { ...r, addFrom: "", addTo: "" });
  const have = useMemo(() => new Set(rows.map((x) => {
    const sph = parsePower(x.sph), cyl = x.cyl.trim() ? parsePower(x.cyl) : 0, add = withAdd ? parsePower(x.add) : null;
    return sph === null || cyl === null ? "" : powerKey({ sph, cyl, add });
  })), [rows, withAdd]);
  const fresh = range.ok ? range.powers.filter((p) => !have.has(powerKey(p))).sort(comparePowers) : [];
  const kept = rows.filter((x) => !isEmptyPower(x)).length;
  const problem = !range.ok ? range.error : kept + fresh.length > MAX_POWERS ? `That would make ${kept + fresh.length} powers. A lens can hold ${MAX_POWERS} at most.` : null;
  const box = (key: "sphFrom" | "sphTo" | "cylFrom" | "cylTo" | "addFrom" | "addTo", label: string) => (
    <input value={r[key]} onChange={(e) => set({ [key]: e.target.value })} aria-label={label} className={cn(small, "tabular-nums")} />
  );
  const pair = (name: string, a: "sphFrom" | "cylFrom" | "addFrom", b: "sphTo" | "cylTo" | "addTo") => (
    <div className="min-w-0"><span className="mb-1 block text-xs text-ink-soft">{name} from / to</span>
      <div className="flex items-center gap-1.5">{box(a, `${name} from`)}<span className="text-xs text-ink-faint">to</span>{box(b, `${name} to`)}</div></div>
  );
  return (
    <div className="rounded-control border border-pine/30 bg-pine-tint/40 p-3.5">
      <p className="mb-2 text-sm font-medium text-pine-deep">Add a range of powers</p>
      <div className={cn("grid gap-3 sm:items-end", withAdd ? "sm:grid-cols-[1fr_1fr_1fr_5.5rem]" : "sm:grid-cols-[1fr_1fr_5.5rem]")}>
        {pair("SPH", "sphFrom", "sphTo")}{pair("CYL", "cylFrom", "cylTo")}{withAdd ? pair("ADD", "addFrom", "addTo") : null}
        <label className="block"><span className="mb-1 block text-xs text-ink-soft">Step</span>
          <select value={r.step} onChange={(e) => set({ step: e.target.value })} className={small}><option value="0.25">0.25</option><option value="0.50">0.50</option><option value="1.00">1.00</option></select></label>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
        <Button type="button" tone="secondary" disabled={Boolean(problem) || !fresh.length} onClick={() => {
          setRows((rs) => [...rs.filter((x) => !isEmptyPower(x)), ...fresh.map((p) => blankPower(formatPower(p.sph), formatPower(p.cyl), p.add === null ? "" : formatPower(p.add)))]);
          setNote(`Added ${fresh.length} power${fresh.length === 1 ? "" : "s"}.`);
        }}>{fresh.length && !problem ? `Add ${fresh.length} power${fresh.length === 1 ? "" : "s"}` : "Add powers"}</Button>
        {([["Minus", { sphFrom: "-0.25", sphTo: "-4.00", cylFrom: "0.00", cylTo: "0.00" }], ["Plus", { sphFrom: "+0.25", sphTo: "+4.00", cylFrom: "0.00", cylTo: "0.00" }],
          ["Minus with CYL", { sphFrom: "0.00", sphTo: "-4.00", cylFrom: "0.00", cylTo: "-2.00" }], ["Plano", { sphFrom: "0.00", sphTo: "0.00", cylFrom: "0.00", cylTo: "0.00" }]] as const).map(([label, p]) => (
          <button key={label} type="button" className="rounded-control border border-line-strong bg-surface px-2 py-1 hover:bg-sunken" onClick={() => set({ ...p, step: "0.25" })}>{label}</button>
        ))}
        <span role="status" className={problem ? "text-alert" : "text-pine-deep"}>{note ?? problem ?? (fresh.length ? "" : "All of these are already in the list.")}</span>
      </div>
    </div>
  );
}
