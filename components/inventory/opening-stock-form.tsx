"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { EXPIRY_MAX } from "@/lib/inventory/expiry";
import { findItems, findOpticalProducts, postOpeningStock, type OpeningLine } from "@/app/actions/inventory";
import type { ItemRow, OpticalProductRow } from "@/lib/inventory/data";
import type { StockMode } from "@/lib/auth/context";
import { variantPower } from "@/lib/inventory/lens-power";
import { PowerGrid } from "@/components/inventory/power-grid";
import { Button } from "@/components/ui/primitives";
import { cn } from "@/lib/cn";

const small = "w-full rounded-control border border-line-strong bg-surface px-2 py-1.5 text-sm text-ink placeholder:text-ink-faint";
type Row = { item: ItemRow | null; unit_id: string; qty: string; batch_no: string; expiry_date: string; unit_cost: string; mrp: string; override_reason: string };
const blank = (): Row => ({ item: null, unit_id: "", qty: "", batch_no: "", expiry_date: "", unit_cost: "", mrp: "", override_reason: "" });
const needsBatch = (it: ItemRow | null) => Boolean(it && (it.item_type === "medicine" || it.track_expiry));

export function ItemPicker({ onPick, placeholder = "Search item", scope = "all" }: { onPick: (i: ItemRow) => void; placeholder?: string; scope?: "all" | "pharmacy" | "optical" }) {
  const [q, setQ] = useState("");
  const [list, setList] = useState<ItemRow[]>([]);
  useEffect(() => {
    if (q.trim().length < 2) return;
    let live = true;
    const t = setTimeout(() => findItems(q, scope).then((r) => { if (live) setList(r); }), 250);
    return () => { live = false; clearTimeout(t); };
  }, [q, scope]);
  return (
    <div className="relative">
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} aria-label="Item" className={small} />
      {q.trim().length >= 2 && list.length ? (
        <ul className="absolute z-10 mt-1 max-h-60 w-80 max-w-[85vw] overflow-auto rounded-control border border-line bg-surface shadow-lg">
          {list.map((i) => (
            <li key={i.id}>
              <button type="button" onClick={() => { onPick(i); setQ(""); setList([]); }} className="block w-full px-3 py-2 text-left text-sm hover:bg-sunken">
                <span className="font-medium">{i.name}</span>
                <span className="block text-xs text-ink-faint">
                  {i.optical
                    ? [i.category, i.manufacturer, i.optical.product_kind === "glasses" ? "Glasses" : i.optical.product_kind === "lens" ? "Lens" : "Accessory"].filter(Boolean).join(" · ")
                    : [i.generic, i.strength].filter(Boolean).join(" ")}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** Quick-fill all variants of an optical product into the opening stock grid at once. */
function OpticalProductLoader({ onLoad }: { onLoad: (p: OpticalProductRow, defaultCost: string, defaultMrp: string) => void }) {
  const [q, setQ] = useState("");
  const [list, setList] = useState<OpticalProductRow[]>([]);
  const [picked, setPicked] = useState<OpticalProductRow | null>(null);
  const [cost, setCost] = useState("");
  const [mrp, setMrp] = useState("");

  useEffect(() => {
    if (q.trim().length < 2) return;
    let live = true;
    const t = setTimeout(() => findOpticalProducts(q).then((r) => { if (live) setList(r); }), 250);
    return () => { live = false; clearTimeout(t); };
  }, [q]);

  return (
    <div className="rounded-control border border-pine/30 bg-pine-tint/40 p-3">
      <p className="mb-2 text-sm font-medium text-pine-deep">Quick fill by glass / lens product</p>
      {picked ? (
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-44 flex-1 text-sm">
            <span className="font-medium">{[picked.company, picked.name].filter(Boolean).join(" ")}</span>
            <span className="block text-xs text-ink-soft">{picked.variants.filter((v) => v.is_active).length} active variants ({picked.default_unit_name})</span>
          </div>
          <label className="w-28"><span className="mb-0.5 block text-xs text-ink-soft">Default cost</span>
            <input value={cost} onChange={(e) => setCost(e.target.value)} inputMode="decimal" placeholder="Optional" className={small} /></label>
          <label className="w-28"><span className="mb-0.5 block text-xs text-ink-soft">Default MRP</span>
            <input value={mrp} onChange={(e) => setMrp(e.target.value)} inputMode="decimal" placeholder="Optional" className={small} /></label>
          <Button type="button" tone="secondary" onClick={() => { onLoad(picked, cost, mrp); setPicked(null); setCost(""); setMrp(""); }}>{picked.product_kind === "lens" && !picked.track_expiry ? "Open the power grid" : "Add all variants"}</Button>
          <button type="button" className="px-2 py-1.5 text-sm text-ink-soft hover:underline" onClick={() => setPicked(null)}>Cancel</button>
        </div>
      ) : (
        <div className="relative max-w-md">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Type a glass or lens product to load all its variants" className={small} />
          {q.trim().length >= 2 && list.length ? (
            <ul className="absolute z-10 mt-1 max-h-56 w-full overflow-auto rounded-control border border-line bg-surface shadow-lg">
              {list.map((p) => (
                <li key={p.id}>
                  <button type="button" onClick={() => { setPicked(p); setQ(""); setList([]); }} className="block w-full px-3 py-2 text-left text-sm hover:bg-sunken">
                    <span className="font-medium">{[p.company, p.name].filter(Boolean).join(" ")}</span>
                    <span className="block text-xs text-ink-faint">{[p.category, `${p.variants.filter((v) => v.is_active).length} variants`].filter(Boolean).join(" · ")}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      )}
    </div>
  );
}

type Tray = { product: OpticalProductRow; cost: string; mrp: string; qty: Record<string, string> };
const inTray = (p: OpticalProductRow) => p.variants.filter((v) => v.is_active && variantPower(v));

/** One lens as an SPH x CYL tray: type how many of each power, one cost and MRP for all of them. */
function LensTray({ tray, onChange, onRemove }: { tray: Tray; onChange: (t: Tray) => void; onRemove: () => void }) {
  const { product: p } = tray;
  const total = Object.values(tray.qty).reduce((s, q) => s + (Number(q) || 0), 0);
  return (
    <section className="space-y-2 rounded-control border border-line p-3" aria-label={`${p.name} powers`}>
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-44 flex-1 text-sm"><span className="font-medium">{[p.company, p.name].filter(Boolean).join(" ")}</span>
          <span className="block text-xs text-ink-soft">{total} {p.default_unit_name} entered. Empty boxes are not posted.</span></div>
        <label className="w-28"><span className="mb-0.5 block text-xs text-ink-soft">Cost / {p.default_unit_name}</span>
          <input value={tray.cost} onChange={(e) => onChange({ ...tray, cost: e.target.value })} inputMode="decimal" className={small} /></label>
        <label className="w-28"><span className="mb-0.5 block text-xs text-ink-soft">MRP / {p.default_unit_name}</span>
          <input value={tray.mrp} onChange={(e) => onChange({ ...tray, mrp: e.target.value })} inputMode="decimal" className={small} /></label>
        <button type="button" className="px-2 py-1.5 text-sm text-ink-soft hover:text-alert" onClick={onRemove}>Remove</button>
      </div>
      <PowerGrid cells={inTray(p).map((v) => ({ id: v.item_id, power: variantPower(v)!, content: (
        <input value={tray.qty[v.item_id] ?? ""} onChange={(e) => onChange({ ...tray, qty: { ...tray.qty, [v.item_id]: e.target.value } })} inputMode="decimal"
          aria-label={`Quantity of ${v.variant_label}`} className="w-14 rounded-control border border-line-strong bg-surface px-1.5 py-1 text-center text-sm" />
      ) }))} />
    </section>
  );
}

/** Opening stock (W-40): what is on the shelf on day one, lot by lot. Posted once, to the ledger
 *  and the accounts (Dr Inventory / Cr Opening balances). */
export function OpeningStockForm({ storeId, storeName, stockMode = "pharmacy" }: { storeId: string; storeName: string; stockMode?: StockMode }) {
  const router = useRouter();
  const [rows, setRows] = useState<Row[]>([blank()]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const key = useRef(crypto.randomUUID());
  const set = (i: number, patch: Partial<Row>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const [trays, setTrays] = useState<Tray[]>([]);
  const trayLines = trays.flatMap((t) => inTray(t.product).filter((v) => (t.qty[v.item_id] ?? "").trim() && Number(t.qty[v.item_id]) !== 0).map((v) => ({ t, v, qty: t.qty[v.item_id]!.trim() })));
  const total = rows.reduce((s, r) => s + (Number(r.qty) || 0) * (Number(r.unit_cost) || 0), 0) + trayLines.reduce((s, l) => s + (Number(l.qty) || 0) * (Number(l.t.cost) || 0), 0);

  // In optical mode, hide Batch & Expiry columns unless at least one picked item tracks expiry or is a medicine.
  const showBatchCols = stockMode === "pharmacy" || rows.some((r) => needsBatch(r.item));

  const loadOpticalProduct = (p: OpticalProductRow, defaultCost: string, defaultMrp: string) => {
    // Lenses are typed into a tray; anything with batches and expiry, or no readable power, line by line.
    const tray = p.product_kind === "lens" && !p.track_expiry;
    if (tray && inTray(p).length) setTrays((ts) => (ts.some((t) => t.product.id === p.id) ? ts : [...ts, { product: p, cost: defaultCost, mrp: defaultMrp, qty: {} }]));
    const activeVars = p.variants.filter((v) => v.is_active && !(tray && variantPower(v)));
    if (!activeVars.length) return;
    const newRows: Row[] = activeVars.map((v) => {
      const displayName = [p.company, p.name].filter(Boolean).join(" ") + ` — ${v.variant_label}`;
      const it: ItemRow = {
        id: v.item_id, item_code: v.item_code, item_type: p.product_kind === "glasses" ? "optical_frame" : p.product_kind === "lens" ? "optical_lens" : "optical_accessory",
        name: displayName, is_active: v.is_active, generic: null, strength: null, dosage_form: null, schedule_class: null,
        category: p.category, manufacturer: p.company, reorder_level: v.reorder_level, min_stock_level: v.min_stock_level,
        track_expiry: p.track_expiry, onHand: v.onHand,
        units: [{ id: v.unit_id, name: v.unit_name, factor_to_base: 1, is_base: true, can_purchase: true, can_sell: true }],
        optical: {
          product_id: p.id, product_kind: p.product_kind, product_name: p.name, variant_label: v.variant_label, sort_order: v.sort_order,
          frame_color: v.frame_color, frame_size: v.frame_size, frame_material: v.frame_material, frame_rim: v.frame_rim,
          power_sph: v.power_sph, power_cyl: v.power_cyl, power_add: v.power_add, lens_index: v.lens_index, lens_coating: v.lens_coating,
        },
      };
      return { item: it, unit_id: v.unit_id, qty: "", batch_no: "", expiry_date: "", unit_cost: defaultCost, mrp: defaultMrp, override_reason: "" };
    });
    setRows((rs) => {
      const cleaned = rs.length === 1 && !rs[0]!.item ? [] : rs;
      const existingIds = new Set(cleaned.map((x) => x.item?.id).filter(Boolean));
      return [...cleaned, ...newRows.filter((nr) => !existingIds.has(nr.item!.id))];
    });
  };

  return (
    <div className="space-y-3">
      {stockMode !== "pharmacy" ? <OpticalProductLoader onLoad={loadOpticalProduct} /> : null}
      {trays.map((t) => <LensTray key={t.product.id} tray={t} onChange={(n) => { setMsg(null); setTrays((ts) => ts.map((x) => (x.product.id === n.product.id ? n : x))); }}
        onRemove={() => setTrays((ts) => ts.filter((x) => x.product.id !== t.product.id))} />)}
      <div className={cn("hidden gap-2 px-1 text-xs text-ink-faint lg:grid",
        showBatchCols ? "grid-cols-[2fr_1fr_0.8fr_1fr_1.1fr_0.9fr_0.9fr_auto]" : "grid-cols-[2.4fr_0.8fr_0.8fr_1fr_1fr_auto]")}>
        <span>{stockMode === "optical" ? "Product & variant" : "Item"}</span>
        <span>Unit</span><span>Qty</span>
        {showBatchCols ? <><span>Batch no.</span><span>Expiry</span></> : null}
        <span>Cost / unit</span><span>MRP / unit</span><span />
      </div>
      {rows.map((r, i) => {
        const reqBatch = needsBatch(r.item);
        return (
          <div key={i} className={cn("grid grid-cols-2 gap-2 rounded-control border border-line p-2 lg:border-0 lg:p-0",
            showBatchCols ? "lg:grid-cols-[2fr_1fr_0.8fr_1fr_1.1fr_0.9fr_0.9fr_auto]" : "lg:grid-cols-[2.4fr_0.8fr_0.8fr_1fr_1fr_auto]")}>
            <div className="col-span-2 lg:col-span-1">
              {r.item ? (
                <button type="button" onClick={() => set(i, { item: null, unit_id: "" })} className="w-full truncate rounded-control bg-sunken px-2 py-1.5 text-left text-sm" title="Change item">{r.item.name}</button>
              ) : <ItemPicker scope={stockMode === "optical" ? "optical" : stockMode === "pharmacy" ? "pharmacy" : "all"}
                placeholder={stockMode === "optical" ? "Search category, company, frame or power" : "Search item"}
                onPick={(it) => set(i, { item: it, unit_id: (it.units.find((u) => u.is_base) ?? it.units[0])?.id ?? "" })} />}
            </div>
            <select value={r.unit_id} onChange={(e) => set(i, { unit_id: e.target.value })} aria-label="Unit" className={small} disabled={!r.item}>
              {(r.item?.units ?? []).map((u) => <option key={u.id} value={u.id}>{u.name}{u.is_base ? "" : ` (${u.factor_to_base})`}</option>)}
            </select>
            <input value={r.qty} onChange={(e) => set(i, { qty: e.target.value })} inputMode="decimal" placeholder="Qty" aria-label="Quantity" className={small} />
            {showBatchCols ? (
              <>
                <input value={r.batch_no} onChange={(e) => set(i, { batch_no: e.target.value.toUpperCase() })} placeholder={reqBatch ? "Batch" : "Optional"} aria-label="Batch number" className={small} />
                <input value={r.expiry_date} onChange={(e) => set(i, { expiry_date: e.target.value })} type="date" max={EXPIRY_MAX} aria-label="Expiry date" className={small} />
              </>
            ) : null}
            <input value={r.unit_cost} onChange={(e) => set(i, { unit_cost: e.target.value })} inputMode="decimal" placeholder="Cost" aria-label="Cost per unit" className={small} />
            <input value={r.mrp} onChange={(e) => set(i, { mrp: e.target.value })} inputMode="decimal" placeholder="MRP" aria-label="MRP per unit" className={small} />
            <button type="button" aria-label="Remove line" onClick={() => setRows(rows.length > 1 ? rows.filter((_, j) => j !== i) : [blank()])} className="px-2 text-ink-faint hover:text-alert">×</button>
            {msg && !msg.ok && msg.text.includes("different expiry") && msg.text.includes(`line ${i + 1}`) ? (
              <input value={r.override_reason} onChange={(e) => set(i, { override_reason: e.target.value })} placeholder="Reason the expiry differs (e.g. label reprinted)" className={cn(small, "col-span-2 lg:col-span-8")} />
            ) : null}
          </div>
        );
      })}
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="text-sm text-pine hover:underline" onClick={() => setRows([...rows, blank()])}>Add line</button>
        <span className="ml-auto text-sm text-ink-soft">Value at cost: Rs. {total.toLocaleString("en-IN", { maximumFractionDigits: 2 })}</span>
      </div>
      {msg ? <p role={msg.ok ? "status" : "alert"} className={cn("rounded-control px-3 py-2 text-sm", msg.ok ? "bg-ok-tint text-ok" : "bg-alert-tint text-alert")}>{msg.text}</p> : null}
      <Button type="button" disabled={pending || (!trayLines.length && !rows.some((r) => r.item && Number(r.qty) > 0))} onClick={() => {
        const filled = rows.filter((r) => r.item && Number(r.qty) > 0);
        const n = filled.length + trayLines.length;
        if (!n) return;
        const bad = trayLines.find((l) => !(Number(l.qty) > 0));
        if (bad) { setMsg({ ok: false, text: `${bad.t.product.name} ${bad.v.variant_label}: "${bad.qty}" isn't a quantity.` }); return; }
        const priceless = trays.find((t) => trayLines.some((l) => l.t === t) && !(Number(t.cost) > 0 && Number(t.mrp) > 0));
        if (priceless) { setMsg({ ok: false, text: `${priceless.product.name}: enter its cost and MRP.` }); return; }
        if (!window.confirm(`Post this opening stock (${n} line${n === 1 ? "" : "s"}) into ${storeName}? It goes into the stock ledger and the accounts and can't be edited, only corrected by an adjustment.`)) return;
        start(async () => {
          const lines: OpeningLine[] = filled.map((r) => ({ item_id: r.item!.id, unit_id: r.unit_id, qty: r.qty, batch_no: r.batch_no, expiry_date: r.expiry_date,
            unit_cost: r.unit_cost || "0", mrp: r.mrp, override_reason: r.override_reason }));
          for (const l of trayLines) lines.push({ item_id: l.v.item_id, unit_id: l.v.unit_id, qty: l.qty, unit_cost: l.t.cost, mrp: l.t.mrp });
          const res = await postOpeningStock({ idempotencyKey: key.current, storeId, lines });
          setMsg(res.ok ? { ok: true, text: res.message } : { ok: false, text: res.error });
          if (res.ok) { key.current = crypto.randomUUID(); setRows([blank()]); setTrays([]); router.refresh(); }
        });
      }}>{pending ? "Posting…" : "Post opening stock"}</Button>
    </div>
  );
}
