"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { saveOpticalProduct } from "@/app/actions/inventory";
import type { OpticalKind, OpticalProductRow } from "@/lib/inventory/data";
import { Button } from "@/components/ui/primitives";
import { cn } from "@/lib/cn";

const field = "w-full rounded-control border border-line-strong bg-surface px-3 py-2 text-ink placeholder:text-ink-faint";
const small = "w-full rounded-control border border-line-strong bg-surface px-2.5 py-1.5 text-sm text-ink placeholder:text-ink-faint";
const lbl = "mb-1 block text-sm font-medium";
const hint = "mt-1 block text-xs text-ink-faint";

const DEFAULT_CATEGORIES = [
  "Eyeglasses / Frames", "Sunglasses", "Reading Glasses", "Kids Frames",
  "Single Vision Lens", "Bifocal Lens", "Progressive Lens", "Blue Cut Lens",
  "Photochromic Lens", "Contact Lenses", "Lens Solutions", "Cases & Accessories",
];
const LENS_INDICES = ["", "1.50", "1.56", "1.60", "1.67", "1.74"];
const RIMS = [["", "—"], ["full_rim", "Full rim"], ["half_rim", "Half rim"], ["rimless", "Rimless"], ["other", "Other"]] as const;

type VariantRow = {
  key: string;
  item_id: string | null;
  variant_label: string;
  reorder_level: string;
  barcode: string;
  sku: string;
  is_active: boolean;
  hasStock: boolean;
  showSpecs: boolean;
  frame_color: string;
  frame_size: string;
  frame_material: string;
  frame_rim: string;
  power_sph: string;
  power_cyl: string;
  lens_index: string;
  lens_coating: string;
};

let seq = 0;
const nextKey = () => `v${++seq}`;
const blankVariant = (label = "", sph = ""): VariantRow => ({
  key: nextKey(), item_id: null, variant_label: label, reorder_level: "", barcode: "", sku: "",
  is_active: true, hasStock: false, showSpecs: false,
  frame_color: "", frame_size: "", frame_material: "", frame_rim: "",
  power_sph: sph, power_cyl: "", lens_index: "", lens_coating: "",
});

function formatPower(n: number): string {
  const rounded = Math.round(n * 100) / 100;
  if (Math.abs(rounded) < 0.001) return "0.00";
  return `${rounded > 0 ? "+" : ""}${rounded.toFixed(2)}`;
}

/** Optical / Glass shop product form (D-164): Category -> Company -> Glasses/Lens -> Frames/Power variants. */
export function OpticalProductForm({
  product, lists, backHref = "/admin/medicines",
}: {
  product: OpticalProductRow | null;
  lists: { categories: string[]; manufacturers: string[] };
  backHref?: string;
}) {
  const router = useRouter();
  const [kind, setKind] = useState<OpticalKind>(product?.product_kind ?? "glasses");
  const [category, setCategory] = useState(product?.category ?? "");
  const [company, setCompany] = useState(product?.company ?? "");
  const [name, setName] = useState(product?.name ?? "");
  const [unitName, setUnitName] = useState(product?.default_unit_name ?? (product?.product_kind === "lens" ? "pair" : "pcs"));
  const [unitTouched, setUnitTouched] = useState(Boolean(product));
  const [trackExpiry, setTrackExpiry] = useState(product?.track_expiry ?? false);
  const [taxCategory, setTaxCategory] = useState(product?.tax_category ?? "exempt");
  const [notes, setNotes] = useState(product?.notes ?? "");
  const [isActive, setIsActive] = useState(product?.is_active ?? true);

  const [variants, setVariants] = useState<VariantRow[]>(() => product?.variants.length
    ? product.variants.map((v) => ({
        key: v.item_id, item_id: v.item_id, variant_label: v.variant_label,
        reorder_level: v.reorder_level === null ? "" : String(v.reorder_level),
        barcode: v.barcode ?? "", sku: v.sku ?? "", is_active: v.is_active, hasStock: v.hasStock,
        showSpecs: Boolean(v.frame_color || v.frame_size || v.frame_material || v.frame_rim || v.lens_index || v.lens_coating || v.power_cyl !== null),
        frame_color: v.frame_color ?? "", frame_size: v.frame_size ?? "", frame_material: v.frame_material ?? "", frame_rim: v.frame_rim ?? "",
        power_sph: v.power_sph === null ? "" : formatPower(v.power_sph),
        power_cyl: v.power_cyl === null ? "" : formatPower(v.power_cyl),
        lens_index: v.lens_index ?? "", lens_coating: v.lens_coating ?? "",
      }))
    : [blankVariant()]);

  // 1-click Lens Power Range Generator state
  const [pFrom, setPFrom] = useState("-0.25");
  const [pTo, setPTo] = useState("-4.00");
  const [pStep, setPStep] = useState("0.25");
  const [pPrefix, setPPrefix] = useState("");
  const [genNote, setGenNote] = useState<string | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const lockedKind = Boolean(product?.hasStock);

  const categories = [...new Set([...lists.categories, ...DEFAULT_CATEGORIES])];
  const setVar = (key: string, patch: Partial<VariantRow>) => setVariants((vs) => vs.map((v) => (v.key === key ? { ...v, ...patch } : v)));

  const changeKind = (next: OpticalKind) => {
    setKind(next);
    if (!unitTouched) setUnitName(next === "lens" ? "pair" : "pcs");
  };

  const generatePowers = () => {
    setGenNote(null);
    const a = Number(pFrom), b = Number(pTo), step = Number(pStep);
    if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(step) || step <= 0) {
      setGenNote("Enter valid From, To and Step powers (e.g. -0.25 to -4.00, step 0.25).");
      return;
    }
    if (a < -30 || a > 30 || b < -30 || b > 30) {
      setGenNote("Powers must be between -30.00 and +30.00.");
      return;
    }
    const dir = b >= a ? 1 : -1;
    const count = Math.floor(Math.abs(b - a) / step + 1e-9) + 1;
    if (count > 80) {
      setGenNote("Generate up to 80 powers at a time (use a smaller range or larger step).");
      return;
    }
    const existing = new Set(variants.map((v) => v.variant_label.trim().toLowerCase()).filter(Boolean));
    const added: VariantRow[] = [];
    const pref = pPrefix.trim();
    for (let i = 0; i < count; i++) {
      const val = Math.round((a + dir * i * step) * 100) / 100;
      const pText = formatPower(val);
      const label = pref ? `${pref} ${pText}` : pText;
      if (existing.has(label.toLowerCase())) continue;
      existing.add(label.toLowerCase());
      added.push(blankVariant(label, pText));
    }
    if (!added.length) {
      setGenNote("All powers in that range are already in the list.");
      return;
    }
    // Drop a lone empty placeholder row when generating.
    setVariants((vs) => {
      const cleaned = vs.length === 1 && !vs[0]!.variant_label.trim() && !vs[0]!.item_id ? [] : vs;
      return [...cleaned, ...added];
    });
    setGenNote(`Added ${added.length} power variant${added.length === 1 ? "" : "s"}.`);
  };

  const variantHeading = kind === "glasses" ? "Frame variants" : kind === "lens" ? "Power variants" : "Variants";
  const variantColLabel = kind === "glasses" ? "Frame variant (colour / size / model)" : kind === "lens" ? "Power (e.g. -1.50, +2.00, -1.00 / -0.50)" : "Variant";
  const variantPlaceholder = kind === "glasses" ? "e.g. Matte Black · 52mm" : kind === "lens" ? "e.g. -1.50 or -1.00 / -0.50" : "e.g. Hard Case Black";
  const sampleBase = [company.trim(), name.trim()].filter(Boolean).join(" ") || (kind === "lens" ? "Essilor Blue Cut 1.56" : "Ray-Ban Aviator");
  const sampleVar = variants.find((v) => v.variant_label.trim())?.variant_label.trim() || (kind === "lens" ? "-1.50" : "Matte Black · 52mm");

  return (
    <form className="space-y-6" onSubmit={(e) => {
      e.preventDefault();
      setError(null);
      const clean = variants.filter((v) => v.variant_label.trim() || v.item_id);
      if (!clean.length) { setError(`Add at least one ${kind === "glasses" ? "frame variant" : kind === "lens" ? "power" : "variant"}.`); return; }
      start(async () => {
        const res = await saveOpticalProduct(product?.id ?? null, {
          product_kind: kind, category, company, name, unit_name: unitName,
          track_expiry: trackExpiry, tax_category: taxCategory, notes, is_active: isActive,
          variants: clean.map((v) => ({
            item_id: v.item_id, variant_label: v.variant_label, reorder_level: v.reorder_level,
            barcode: v.barcode, sku: v.sku, is_active: v.is_active,
            frame_color: v.frame_color, frame_size: v.frame_size, frame_material: v.frame_material, frame_rim: v.frame_rim,
            power_sph: v.power_sph, power_cyl: v.power_cyl, lens_index: v.lens_index, lens_coating: v.lens_coating,
          })),
        });
        if (res.ok) { router.push(backHref); router.refresh(); }
        else setError(res.error);
      });
    }}>
      <datalist id="dl-opt-categories">{categories.map((c) => <option key={c} value={c} />)}</datalist>
      <datalist id="dl-opt-companies">{lists.manufacturers.map((m) => <option key={m} value={m} />)}</datalist>

      {/* 1. Category, Company, Glasses/Lens & Product Name */}
      <section className="grid gap-4 rounded-panel border border-line bg-surface p-5 sm:grid-cols-4">
        <div className="sm:col-span-4 flex flex-wrap gap-2" role="radiogroup" aria-label="Product type">
          {([
            ["glasses", "Glasses / Frame"],
            ["lens", "Lens"],
            ["accessory", "Accessory (case, solution…)"],
          ] as const).map(([v, l]) => (
            <button key={v} type="button" role="radio" aria-checked={kind === v} disabled={lockedKind}
              onClick={() => changeKind(v)}
              className={cn("rounded-control border px-3.5 py-2 text-sm", kind === v ? "border-pine bg-pine-tint font-medium text-pine-deep" : "border-line-strong")}>
              {l}
            </button>
          ))}
        </div>

        <label className="block sm:col-span-2">
          <span className={lbl}>Category</span>
          <input value={category} onChange={(e) => setCategory(e.target.value)} list="dl-opt-categories"
            placeholder={kind === "glasses" ? "e.g. Sunglasses, Eyeglasses / Frames" : kind === "lens" ? "e.g. Single Vision Lens, Contact Lenses" : "e.g. Lens Solutions, Cases"}
            className={field} autoFocus={!product} />
        </label>

        <label className="block sm:col-span-2">
          <span className={lbl}>Company / Brand</span>
          <input value={company} onChange={(e) => setCompany(e.target.value)} list="dl-opt-companies"
            placeholder={kind === "glasses" ? "e.g. Ray-Ban, Titan, Fastrack" : "e.g. Essilor, Crizal, Zeiss, Bausch & Lomb"}
            className={field} />
        </label>

        <label className="block sm:col-span-3">
          <span className={lbl}>{kind === "glasses" ? "Glasses / Model name" : kind === "lens" ? "Lens name / series" : "Product name"}</span>
          <input value={name} onChange={(e) => setName(e.target.value)} required
            placeholder={kind === "glasses" ? "e.g. Aviator RB3025 or TR90 Half-Rim" : kind === "lens" ? "e.g. Blue Cut 1.56 ARC" : "e.g. Microfiber Cleaning Kit"}
            className={field} />
        </label>

        <label className="block">
          <span className={lbl}>Counted in</span>
          <select value={["pcs", "pair", "box", "bottle"].includes(unitName) ? unitName : "pcs"} disabled={Boolean(product?.hasStock)}
            onChange={(e) => { setUnitName(e.target.value); setUnitTouched(true); }} className={field}>
            <option value="pcs">pcs</option>
            <option value="pair">pair</option>
            <option value="box">box</option>
            <option value="bottle">bottle</option>
          </select>
          <span className={hint}>{product?.hasStock ? "Fixed once stocked" : kind === "lens" ? "Usually pair or pcs" : "Usually pcs"}</span>
        </label>
      </section>

      {/* 2. Variants: Frames (for glasses) or Powers (for lenses) */}
      <section className="space-y-4 rounded-panel border border-line bg-surface p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="font-semibold">{variantHeading}</h2>
            <p className="text-sm text-ink-soft">
              Each variant tracks its own stock, price and sales. On bills it prints as <span className="font-medium text-ink">{sampleBase} — {sampleVar}</span>.
            </p>
          </div>
          <span className="text-sm text-ink-faint">{variants.length} variant{variants.length === 1 ? "" : "s"}</span>
        </div>

        {/* 1-click Power Range Generator for Lenses */}
        {kind === "lens" ? (
          <div className="rounded-control border border-pine/30 bg-pine-tint/40 p-3.5">
            <p className="mb-2 text-sm font-medium text-pine-deep">Quick power range generator</p>
            <div className="grid gap-2 sm:grid-cols-[1fr_1fr_1fr_1.2fr_auto] sm:items-end">
              <label className="block"><span className="mb-1 block text-xs text-ink-soft">From power</span>
                <input value={pFrom} onChange={(e) => setPFrom(e.target.value)} placeholder="-0.25" className={small} /></label>
              <label className="block"><span className="mb-1 block text-xs text-ink-soft">To power</span>
                <input value={pTo} onChange={(e) => setPTo(e.target.value)} placeholder="-4.00" className={small} /></label>
              <label className="block"><span className="mb-1 block text-xs text-ink-soft">Step</span>
                <select value={pStep} onChange={(e) => setPStep(e.target.value)} className={small}>
                  <option value="0.25">0.25</option>
                  <option value="0.50">0.50</option>
                  <option value="1.00">1.00</option>
                </select></label>
              <label className="block"><span className="mb-1 block text-xs text-ink-soft">Prefix (optional)</span>
                <input value={pPrefix} onChange={(e) => setPPrefix(e.target.value)} placeholder="e.g. SPH or blank" className={small} /></label>
              <Button type="button" tone="secondary" onClick={generatePowers}>Generate powers</Button>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
              <button type="button" className="rounded-control border border-line-strong bg-surface px-2 py-1 hover:bg-sunken"
                onClick={() => { setPFrom("-0.25"); setPTo("-4.00"); setPStep("0.25"); }}>Minus −0.25 to −4.00</button>
              <button type="button" className="rounded-control border border-line-strong bg-surface px-2 py-1 hover:bg-sunken"
                onClick={() => { setPFrom("+0.50"); setPTo("+3.50"); setPStep("0.25"); }}>Plus +0.50 to +3.50</button>
              <button type="button" className="rounded-control border border-line-strong bg-surface px-2 py-1 hover:bg-sunken"
                onClick={() => {
                  if (!variants.some((v) => v.variant_label.trim().toLowerCase() === "plano (0.00)")) {
                    setVariants((vs) => [...(vs.length === 1 && !vs[0]!.variant_label.trim() && !vs[0]!.item_id ? [] : vs), blankVariant("Plano (0.00)", "0.00")]);
                  }
                }}>+ Plano (0.00)</button>
              {genNote ? <span className="text-pine-deep">{genNote}</span> : null}
            </div>
          </div>
        ) : null}

        <div className="space-y-2">
          <div className="hidden grid-cols-[2fr_0.7fr_1fr_auto] gap-2 px-1 text-xs text-ink-faint sm:grid">
            <span>{variantColLabel}</span><span>Reorder at ({unitName})</span><span>Barcode (optional)</span><span />
          </div>
          {variants.map((v, idx) => (
            <div key={v.key} className={cn("rounded-control border border-line p-2.5 sm:border-0 sm:p-0", !v.is_active && "opacity-60")}>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-[2fr_0.7fr_1fr_auto]">
                <input value={v.variant_label} onChange={(e) => setVar(v.key, { variant_label: e.target.value })}
                  placeholder={variantPlaceholder} aria-label={`${variantColLabel} #${idx + 1}`} required className={cn(small, "col-span-2 sm:col-span-1")} />
                <input value={v.reorder_level} onChange={(e) => setVar(v.key, { reorder_level: e.target.value })}
                  inputMode="decimal" placeholder="Optional" aria-label={`Reorder level #${idx + 1}`} className={small} />
                <input value={v.barcode} onChange={(e) => setVar(v.key, { barcode: e.target.value })}
                  placeholder="Scan or type" aria-label={`Barcode #${idx + 1}`} className={small} />
                <div className="col-span-2 flex items-center justify-end gap-2 sm:col-span-1">
                  <button type="button" className="text-xs text-pine hover:underline"
                    onClick={() => setVar(v.key, { showSpecs: !v.showSpecs })}>{v.showSpecs ? "Hide specs" : "Specs"}</button>
                  {v.item_id ? (
                    <label className="flex items-center gap-1 text-xs text-ink-soft">
                      <input type="checkbox" checked={v.is_active} onChange={(e) => setVar(v.key, { is_active: e.target.checked })} />Active
                    </label>
                  ) : (
                    <button type="button" aria-label="Remove variant" className="px-1.5 text-ink-faint hover:text-alert"
                      onClick={() => setVariants((vs) => (vs.length > 1 ? vs.filter((x) => x.key !== v.key) : [blankVariant()]))}>×</button>
                  )}
                </div>
              </div>

              {v.showSpecs ? (
                <div className="mt-2 grid gap-2 rounded-control bg-sunken/50 p-2.5 sm:grid-cols-4">
                  {kind === "glasses" ? (
                    <>
                      <label className="block"><span className="mb-0.5 block text-xs text-ink-soft">Colour</span>
                        <input value={v.frame_color} onChange={(e) => setVar(v.key, { frame_color: e.target.value })} placeholder="e.g. Matte Black" className={small} /></label>
                      <label className="block"><span className="mb-0.5 block text-xs text-ink-soft">Size</span>
                        <input value={v.frame_size} onChange={(e) => setVar(v.key, { frame_size: e.target.value })} placeholder="e.g. 52-18-140" className={small} /></label>
                      <label className="block"><span className="mb-0.5 block text-xs text-ink-soft">Rim</span>
                        <select value={v.frame_rim} onChange={(e) => setVar(v.key, { frame_rim: e.target.value })} className={small}>
                          {RIMS.map(([val, lab]) => <option key={val} value={val}>{lab}</option>)}
                        </select></label>
                      <label className="block"><span className="mb-0.5 block text-xs text-ink-soft">Material</span>
                        <input value={v.frame_material} onChange={(e) => setVar(v.key, { frame_material: e.target.value })} placeholder="e.g. TR90, Metal" className={small} /></label>
                    </>
                  ) : kind === "lens" ? (
                    <>
                      <label className="block"><span className="mb-0.5 block text-xs text-ink-soft">SPH</span>
                        <input value={v.power_sph} onChange={(e) => setVar(v.key, { power_sph: e.target.value })} placeholder="-1.50" className={small} /></label>
                      <label className="block"><span className="mb-0.5 block text-xs text-ink-soft">CYL</span>
                        <input value={v.power_cyl} onChange={(e) => setVar(v.key, { power_cyl: e.target.value })} placeholder="-0.50" className={small} /></label>
                      <label className="block"><span className="mb-0.5 block text-xs text-ink-soft">Index</span>
                        <select value={v.lens_index} onChange={(e) => setVar(v.key, { lens_index: e.target.value })} className={small}>
                          {LENS_INDICES.map((ix) => <option key={ix} value={ix}>{ix || "—"}</option>)}
                        </select></label>
                      <label className="block"><span className="mb-0.5 block text-xs text-ink-soft">Coating</span>
                        <input value={v.lens_coating} onChange={(e) => setVar(v.key, { lens_coating: e.target.value })} placeholder="e.g. Blue Cut, ARC" className={small} /></label>
                    </>
                  ) : null}
                  <label className="block sm:col-span-2"><span className="mb-0.5 block text-xs text-ink-soft">SKU / Model code (optional)</span>
                    <input value={v.sku} onChange={(e) => setVar(v.key, { sku: e.target.value })} placeholder="Optional" className={small} /></label>
                </div>
              ) : null}
            </div>
          ))}
        </div>

        <button type="button" className="text-sm font-medium text-pine hover:underline"
          onClick={() => setVariants((vs) => [...vs, blankVariant()])}>
          + Add {kind === "glasses" ? "frame variant" : kind === "lens" ? "power variant" : "variant"}
        </button>
      </section>

      {/* 3. Optional extras folded away (D-149 style) */}
      <details className="group rounded-panel border border-line bg-surface p-5" open={trackExpiry || taxCategory !== "exempt" || Boolean(notes)}>
        <summary className="cursor-pointer list-none font-semibold [&::-webkit-details-marker]:hidden">
          <span className="text-pine group-open:hidden">More details</span><span className="hidden text-pine group-open:inline">Fewer details</span>
          <span className="ml-2 text-sm font-normal text-ink-faint">expiry tracking (for contact lenses/solutions), VAT, notes. Optional.</span>
        </summary>
        <div className="mt-4 grid gap-4 sm:grid-cols-3">
          <label className="flex items-start gap-2.5 sm:col-span-2">
            <input type="checkbox" checked={trackExpiry} onChange={(e) => setTrackExpiry(e.target.checked)} className="mt-1" />
            <span>
              <span className="block text-sm font-medium">Track batch number &amp; expiry date</span>
              <span className="block text-xs text-ink-faint">Leave off for frames and optical lenses. Turn on for contact lenses or lens solutions that expire.</span>
            </span>
          </label>
          <label className="block"><span className={lbl}>VAT</span>
            <select value={taxCategory} onChange={(e) => setTaxCategory(e.target.value)} className={field}>
              <option value="exempt">Exempt</option>
              <option value="vat13">13%</option>
            </select>
          </label>
          <label className="block sm:col-span-3"><span className={lbl}>Notes</span>
            <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" className={field} />
          </label>
        </div>
      </details>

      {product ? (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />
          In use (untick to stop selling and ordering all variants of this product)
        </label>
      ) : null}

      {error ? <p role="alert" className="rounded-control bg-alert-tint px-3 py-2 text-sm text-alert">{error}</p> : null}

      <div className="flex gap-2">
        <Button type="submit" disabled={pending}>{pending ? "Saving…" : product ? "Save product" : "Save product & variants"}</Button>
        <Button type="button" tone="secondary" onClick={() => router.push(backHref)}>Cancel</Button>
      </div>
    </form>
  );
}
