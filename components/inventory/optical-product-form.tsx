"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { saveOpticalProduct, type OpticalVariantInput } from "@/app/actions/inventory";
import type { LensDesign, OpticalKind, OpticalProductRow } from "@/lib/inventory/data";
import { readPowers } from "@/lib/inventory/lens-power";
import { blankPower, isEmptyPower, LensPowers, savedPower, type PowerRow } from "@/components/inventory/lens-powers";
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
const LENS_INDICES = ["1.50", "1.55", "1.56", "1.60", "1.67", "1.74"];
const COATINGS = ["Anti-reflection", "Blue cut", "Photochromic", "Hard coat", "Uncoated"];
const DESIGNS: [LensDesign, string][] = [["single_vision", "Single vision"], ["bifocal", "Bifocal"], ["progressive", "Progressive"]];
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
};

let seq = 0;
const nextKey = () => `v${++seq}`;
const blankVariant = (): VariantRow => ({
  key: nextKey(), item_id: null, variant_label: "", reorder_level: "", barcode: "", sku: "",
  is_active: true, hasStock: false, showSpecs: false,
  frame_color: "", frame_size: "", frame_material: "", frame_rim: "",
});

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
  const [unitName, setUnitName] = useState(product?.default_unit_name ?? "pcs");
  const [trackExpiry, setTrackExpiry] = useState(product?.track_expiry ?? false);
  const [taxCategory, setTaxCategory] = useState(product?.tax_category ?? "exempt");
  const [notes, setNotes] = useState(product?.notes ?? "");
  const [isActive, setIsActive] = useState(product?.is_active ?? true);

  // Lens: what the packet prints once for every power, and the powers themselves (D-166).
  const [design, setDesign] = useState<LensDesign>(product?.lens_design ?? "single_vision");
  const [lensIndex, setLensIndex] = useState(product?.lens_index ?? "");
  const [diameter, setDiameter] = useState(product?.diameter_mm === null || product === null ? "" : String(product.diameter_mm));
  const [coating, setCoating] = useState(product?.lens_coating ?? "");
  const [modelCode, setModelCode] = useState(product?.model_code ?? "");
  const [powers, setPowers] = useState<PowerRow[]>(() => (product?.product_kind === "lens" && product.variants.length ? product.variants.map(savedPower) : [blankPower()]));
  const withAdd = design !== "single_vision";

  const [variants, setVariants] = useState<VariantRow[]>(() => product?.variants.length
    ? product.variants.map((v) => ({
        key: v.item_id, item_id: v.item_id, variant_label: v.variant_label,
        reorder_level: v.reorder_level === null ? "" : String(v.reorder_level),
        barcode: v.barcode ?? "", sku: v.sku ?? "", is_active: v.is_active, hasStock: v.hasStock,
        showSpecs: Boolean(v.frame_color || v.frame_size || v.frame_material || v.frame_rim),
        frame_color: v.frame_color ?? "", frame_size: v.frame_size ?? "", frame_material: v.frame_material ?? "", frame_rim: v.frame_rim ?? "",
      }))
    : [blankVariant()]);

  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const lockedKind = Boolean(product?.hasStock);

  const categories = [...new Set([...lists.categories, ...DEFAULT_CATEGORIES])];
  const setVar = (key: string, patch: Partial<VariantRow>) => setVariants((vs) => vs.map((v) => (v.key === key ? { ...v, ...patch } : v)));

  const variantHeading = kind === "glasses" ? "Frame variants" : kind === "lens" ? "Powers" : "Variants";
  const variantColLabel = kind === "glasses" ? "Frame variant (colour / size / model)" : "Variant";
  const variantPlaceholder = kind === "glasses" ? "e.g. Matte Black · 52mm" : "e.g. Hard Case Black";
  const sampleBase = [company.trim(), name.trim()].filter(Boolean).join(" ") || (kind === "lens" ? "Hoya Stellify 155S" : "Ray-Ban Aviator");
  const sampleVar = kind === "lens" ? "-1.00 / -1.50" : variants.find((v) => v.variant_label.trim())?.variant_label.trim() || "Matte Black · 52mm";
  const count = kind === "lens" ? powers.filter((p) => !isEmptyPower(p)).length : variants.length;

  /** The rows to save, or the message that stops the save. */
  const collect = (): OpticalVariantInput[] | string => {
    if (kind === "lens") {
      const rows = powers.filter((p) => !isEmptyPower(p));
      const read = readPowers(rows, withAdd);
      if (!read.ok) return read.error;
      return rows.map((p, i) => ({
        item_id: p.item_id, reorder_level: p.reorder_level, barcode: p.barcode, sku: p.sku, is_active: p.is_active, thickness_mm: p.thickness,
        power_sph: read.powers[i]!.sph, power_cyl: read.powers[i]!.cyl, power_add: read.powers[i]!.add, lens_index: p.lens_index, lens_coating: p.lens_coating,
      }));
    }
    const clean = variants.filter((v) => v.variant_label.trim() || v.item_id);
    if (!clean.length) return `Add at least one ${kind === "glasses" ? "frame variant" : "variant"}.`;
    return clean.map((v) => ({
      item_id: v.item_id, variant_label: v.variant_label, reorder_level: v.reorder_level, barcode: v.barcode, sku: v.sku, is_active: v.is_active,
      frame_color: v.frame_color, frame_size: v.frame_size, frame_material: v.frame_material, frame_rim: v.frame_rim,
    }));
  };

  return (
    <form className="space-y-6" onChange={() => setError(null)} onClick={() => setError(null)} onSubmit={(e) => {
      e.preventDefault();
      setError(null);
      const rows = collect();
      if (typeof rows === "string") { setError(rows); return; }
      start(async () => {
        const res = await saveOpticalProduct(product?.id ?? null, {
          product_kind: kind, category, company, name, unit_name: unitName,
          track_expiry: trackExpiry, tax_category: taxCategory, notes, is_active: isActive,
          lens_design: design, lens_index: lensIndex, diameter_mm: diameter, lens_coating: coating, model_code: modelCode,
          variants: rows,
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
              onClick={() => setKind(v)}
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
            placeholder={kind === "glasses" ? "e.g. Aviator RB3025 or TR90 Half-Rim" : kind === "lens" ? "e.g. Stellify 155S" : "e.g. Microfiber Cleaning Kit"}
            className={field} />
        </label>

        <label className="block">
          <span className={lbl}>Counted in</span>
          <select value={["pcs", "pair", "box", "bottle"].includes(unitName) ? unitName : "pcs"} disabled={Boolean(product?.hasStock)}
            onChange={(e) => setUnitName(e.target.value)} className={field}>
            <option value="pcs">pcs</option>
            <option value="pair">pair</option>
            <option value="box">box</option>
            <option value="bottle">bottle</option>
          </select>
          <span className={hint}>{product?.hasStock ? "Fixed once stocked" : kind === "lens" ? "pcs: one packet, one lens" : "Usually pcs"}</span>
        </label>
      </section>

      {kind === "lens" ? (
        <section className="grid gap-4 rounded-panel border border-line bg-surface p-5 sm:grid-cols-4">
          <div className="sm:col-span-4">
            <h2 className="font-semibold">From the packet</h2>
            <p className="text-sm text-ink-soft">The same on every packet of this lens, whatever its power.</p>
          </div>
          <div className="flex flex-wrap gap-2 sm:col-span-4" role="radiogroup" aria-label="Lens type">
            {DESIGNS.map(([v, l]) => (
              <button key={v} type="button" role="radio" aria-checked={design === v} onClick={() => setDesign(v)}
                className={cn("rounded-control border px-3.5 py-2 text-sm", design === v ? "border-pine bg-pine-tint font-medium text-pine-deep" : "border-line-strong")}>{l}</button>
            ))}
          </div>
          <label className="block"><span className={lbl}>Index</span>
            <input value={lensIndex} onChange={(e) => setLensIndex(e.target.value)} list="dl-opt-index" inputMode="decimal" placeholder="e.g. 1.55" className={field} /></label>
          <label className="block"><span className={lbl}>Diameter (mm)</span>
            <input value={diameter} onChange={(e) => setDiameter(e.target.value)} inputMode="decimal" placeholder="e.g. 72" className={field} /></label>
          <label className="block"><span className={lbl}>Coating</span>
            <input value={coating} onChange={(e) => setCoating(e.target.value)} list="dl-opt-coatings" placeholder="e.g. Anti-reflection" className={field} /></label>
          <label className="block"><span className={lbl}>Code</span>
            <input value={modelCode} onChange={(e) => setModelCode(e.target.value)} placeholder="e.g. SL155SV-H" className={field} /></label>
          <datalist id="dl-opt-index">{LENS_INDICES.map((x) => <option key={x} value={x} />)}</datalist>
          <datalist id="dl-opt-coatings">{COATINGS.map((x) => <option key={x} value={x} />)}</datalist>
        </section>
      ) : null}

      {/* 2. Variants: Frames (for glasses) or Powers (for lenses) */}
      <section className="space-y-4 rounded-panel border border-line bg-surface p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="font-semibold">{variantHeading}</h2>
            <p className="text-sm text-ink-soft">
              Each variant tracks its own stock, price and sales. On bills it prints as <span className="font-medium text-ink">{sampleBase} — {sampleVar}</span>.
            </p>
          </div>
          <span className="text-sm text-ink-faint">{count} {kind === "lens" ? "power" : "variant"}{count === 1 ? "" : "s"}</span>
        </div>

        {kind === "lens" ? <LensPowers rows={powers} setRows={setPowers} withAdd={withAdd} unitName={unitName} /> : (<>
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
          + Add {kind === "glasses" ? "frame variant" : "variant"}
        </button>
        </>)}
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
