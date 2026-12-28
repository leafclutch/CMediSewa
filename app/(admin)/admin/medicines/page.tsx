import Link from "next/link";
import { requireTenant, can } from "@/lib/auth/context";
import { listItems, listOpticalProducts, packText, type OpticalKind } from "@/lib/inventory/data";
import { ButtonLink, PageHeader } from "@/components/ui/primitives";
import { cn } from "@/lib/cn";
import { variantPower } from "@/lib/inventory/lens-power";
import { PowerGrid } from "@/components/inventory/power-grid";

export const metadata = { title: "Catalogue" };
export const dynamic = "force-dynamic";

const SCHEDULE: Record<string, string> = { otc: "OTC", prescription_only: "Rx only", controlled: "Controlled", narcotic: "Narcotic" };
const DESIGN_LABEL = { single_vision: "Single vision", bifocal: "Bifocal", progressive: "Progressive" } as const;
const KIND_LABEL: Record<OpticalKind, string> = { glasses: "Glasses / Frame", lens: "Lens", accessory: "Accessory" };

export default async function Medicines({ searchParams }: { searchParams: Promise<{ q?: string; view?: string; category?: string; company?: string; kind?: string }> }) {
  const ctx = await requireTenant({ operation: "admin.area", permission: "view_stock", allowPendingTenant: true, next: "/admin/medicines" });
  const sp = await searchParams;
  const q = String(sp.q ?? "").slice(0, 60);
  const mode = ctx.stockMode;
  const view: "medicines" | "optical" = mode === "optical" ? "optical" : mode === "pharmacy" ? "medicines" : sp.view === "optical" ? "optical" : "medicines";
  const canManage = can(ctx, "manage_items");

  if (view === "optical") {
    const fCat = String(sp.category ?? "").slice(0, 60);
    const fComp = String(sp.company ?? "").slice(0, 80);
    const fKind = String(sp.kind ?? "all").slice(0, 20);
    const [allProducts, products] = await Promise.all([
      listOpticalProducts(ctx.tenantId),
      listOpticalProducts(ctx.tenantId, { q, category: fCat, company: fComp, kind: fKind }),
    ]);
    const categories = [...new Set(allProducts.map((p) => p.category).filter(Boolean) as string[])].sort();
    const companies = [...new Set(allProducts.map((p) => p.company).filter(Boolean) as string[])].sort();

    return (
      <>
        <PageHeader
          title={mode === "both" ? "Catalogue · Glasses & lenses" : "Products & variants"}
          subtitle="Category, company, glasses or lens, and frames or power as variants. Quantities are across all stores."
          actions={canManage ? <ButtonLink href="/admin/medicines/optical/new">Add glass / lens</ButtonLink> : null}
        />
        {mode === "both" ? (
          <nav aria-label="Catalogue type" className="mb-5 flex gap-1 border-b border-line">
            <Link href="/admin/medicines?view=medicines" className="border-b-2 border-transparent px-4 py-2 text-ink-soft hover:text-ink">Medicines</Link>
            <Link href="/admin/medicines?view=optical" aria-current="page" className="border-b-2 border-pine px-4 py-2 font-medium text-pine-deep">Glasses &amp; lenses</Link>
          </nav>
        ) : null}

        <form className="mb-5 flex flex-wrap items-end gap-2" action="/admin/medicines">
          {mode === "both" ? <input type="hidden" name="view" value="optical" /> : null}
          <input name="q" defaultValue={q} placeholder="Search category, company, model, frame or power"
            className="min-w-56 flex-1 rounded-control border border-line-strong bg-surface px-3 py-2 text-sm" />
          <select name="kind" defaultValue={fKind} aria-label="Type" className="rounded-control border border-line-strong bg-surface px-3 py-2 text-sm">
            <option value="all">All types</option>
            <option value="glasses">Glasses / Frames</option>
            <option value="lens">Lenses</option>
            <option value="accessory">Accessories</option>
          </select>
          {categories.length ? (
            <select name="category" defaultValue={fCat} aria-label="Category" className="rounded-control border border-line-strong bg-surface px-3 py-2 text-sm">
              <option value="">All categories</option>
              {categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          ) : null}
          {companies.length ? (
            <select name="company" defaultValue={fComp} aria-label="Company" className="rounded-control border border-line-strong bg-surface px-3 py-2 text-sm">
              <option value="">All companies</option>
              {companies.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          ) : null}
          <button className="rounded-control border border-line-strong bg-surface px-3.5 py-2 text-sm font-medium hover:bg-sunken">Filter</button>
          {(q || fCat || fComp || fKind !== "all") ? (
            <Link href={mode === "both" ? "/admin/medicines?view=optical" : "/admin/medicines"} className="px-2 py-2 text-sm text-pine hover:underline">Reset</Link>
          ) : null}
        </form>

        {products.length === 0 ? (
          <p className="rounded-panel border border-line bg-surface p-5 text-ink-soft">
            {q || fCat || fComp || fKind !== "all"
              ? "Nothing matches those filters."
              : "No glasses or lenses added yet. Add a product with its frame or power variants, then enter opening stock in Stock."}
          </p>
        ) : (
          <div className="overflow-x-auto rounded-panel border border-line bg-surface">
            <table className="w-full min-w-[46rem] text-left text-[0.95rem]">
              <thead className="text-sm text-ink-faint">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Category</th>
                  <th className="py-2.5 font-medium">Company</th>
                  <th className="py-2.5 font-medium">Glasses / Lens</th>
                  <th className="py-2.5 font-medium">Frames / Power (variants)</th>
                  <th className="px-4 py-2.5 text-right font-medium">In stock</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {products.map((p) => (
                  <tr key={p.id} className={cn(!p.is_active && "text-ink-faint")}>
                    <td className="px-4 py-3 align-top text-sm">{p.category ?? <span className="text-ink-faint">—</span>}</td>
                    <td className="py-3 align-top text-sm font-medium">{p.company ?? <span className="font-normal text-ink-faint">—</span>}</td>
                    <td className="py-3 align-top">
                      {canManage ? (
                        <Link href={`/admin/medicines/optical/${p.id}`} className="font-medium text-pine hover:underline">{p.name}</Link>
                      ) : <span className="font-medium">{p.name}</span>}
                      <span className="block text-xs text-ink-faint">
                        {[p.lens_design ? DESIGN_LABEL[p.lens_design] : KIND_LABEL[p.product_kind], p.lens_index, p.diameter_mm ? `${p.diameter_mm} mm` : null, p.lens_coating].filter(Boolean).join(" · ")} · {p.variants.length} {p.product_kind === "lens" ? "power" : "variant"}{p.variants.length === 1 ? "" : "s"}
                        {p.track_expiry ? " · tracks expiry" : ""}
                        {!p.is_active ? " · inactive" : ""}
                      </span>
                    </td>
                    <td className="py-3 align-top">
                      {p.product_kind === "lens" ? (
                        <PowerGrid className="max-h-72 max-w-[34rem]" cells={p.variants.flatMap((v) => {
                          const power = variantPower(v);
                          const low = v.reorder_level !== null && v.onHand <= v.reorder_level;
                          return power ? [{ id: v.item_id, power, content: (
                            <span className={cn("inline-block min-w-7 rounded px-1.5 py-0.5", !v.is_active ? "text-ink-faint line-through" : low ? "bg-warn-tint font-medium text-warn" : v.onHand > 0 ? "font-medium" : "text-ink-faint")}>{v.onHand}</span>
                          ) }] : [];
                        })} />
                      ) : null}
                      <div className="flex flex-wrap gap-1.5">
                        {p.variants.filter((v) => p.product_kind !== "lens" || !variantPower(v)).map((v) => {
                          const low = v.reorder_level !== null && v.onHand <= v.reorder_level;
                          return (
                            <span key={v.item_id} className={cn(
                              "inline-flex items-baseline gap-1 rounded-control border px-2 py-0.5 text-xs",
                              !v.is_active ? "border-line text-ink-faint line-through"
                                : low ? "border-warn/50 bg-warn-tint text-warn"
                                : v.onHand > 0 ? "border-line-strong bg-canvas text-ink" : "border-line text-ink-soft",
                            )}>
                              <span className="font-medium">{v.variant_label}</span>
                              <span className="tabular-nums text-ink-soft">{v.onHand}</span>
                            </span>
                          );
                        })}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right align-top text-sm font-medium tabular-nums">
                      {p.totalOnHand} {p.default_unit_name}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </>
    );
  }

  // Medicine / Pharmacy catalogue view (unchanged for pharmacy mode; filters out optical variants when in 'both' mode)
  const items = (await listItems(ctx.tenantId, q)).filter((i) => !i.optical);
  return (
    <>
      <PageHeader title={mode === "both" ? "Catalogue · Medicines" : "Medicines & items"} subtitle="Everything the clinic stocks. Quantities are across all stores."
        actions={canManage ? (
          <div className="flex flex-wrap gap-2">
            {mode === "both" ? <ButtonLink href="/admin/medicines/optical/new" tone="secondary">Add glass / lens</ButtonLink> : null}
            <ButtonLink href="/admin/medicines/new">Add item</ButtonLink>
          </div>
        ) : null} />
      {mode === "both" ? (
        <nav aria-label="Catalogue type" className="mb-5 flex gap-1 border-b border-line">
          <Link href="/admin/medicines?view=medicines" aria-current="page" className="border-b-2 border-pine px-4 py-2 font-medium text-pine-deep">Medicines</Link>
          <Link href="/admin/medicines?view=optical" className="border-b-2 border-transparent px-4 py-2 text-ink-soft hover:text-ink">Glasses &amp; lenses</Link>
        </nav>
      ) : null}
      <form className="mb-4 flex max-w-md gap-2" action="/admin/medicines">
        <input name="q" defaultValue={q} placeholder="Search by name or code" className="w-full rounded-control border border-line-strong bg-surface px-3 py-2" />
      </form>
      {items.length === 0 ? (
        <p className="rounded-panel border border-line bg-surface p-5 text-ink-soft">{q ? "Nothing matches." : "No items yet. Add your medicines, then enter opening stock in Stock."}</p>
      ) : (
        <div className="overflow-x-auto rounded-panel border border-line bg-surface">
          <table className="w-full min-w-[42rem] text-left text-[0.95rem]">
            <thead className="text-sm text-ink-faint"><tr>
              <th className="px-4 py-2 font-medium">Item</th><th className="py-2 font-medium">Generic, strength, form</th>
              <th className="py-2 font-medium">Rule</th><th className="px-4 py-2 text-right font-medium">In stock</th></tr></thead>
            <tbody className="divide-y divide-line">
              {items.map((i) => {
                const low = i.reorder_level !== null && i.onHand <= i.reorder_level;
                const critical = i.min_stock_level !== null && i.onHand <= i.min_stock_level;
                return (
                  <tr key={i.id} className={i.is_active ? "" : "text-ink-faint"}>
                    <td className="px-4 py-2.5">
                      {canManage ? <Link href={`/admin/medicines/${i.id}`} className="font-medium text-pine hover:underline">{i.name}</Link> : <span className="font-medium">{i.name}</span>}
                      <span className="block text-xs text-ink-faint">{i.item_code}{i.manufacturer ? `, ${i.manufacturer}` : ""}{i.is_active ? "" : ", not in use"}</span>
                    </td>
                    <td className="py-2.5 text-sm text-ink-soft">{[i.generic, i.strength, i.dosage_form].filter(Boolean).join(", ") || i.item_type}</td>
                    <td className="py-2.5 text-sm">{i.schedule_class ? SCHEDULE[i.schedule_class] : ""}</td>
                    <td className={`px-4 py-2.5 text-right text-sm ${critical ? "font-semibold text-alert" : low ? "text-warn" : ""}`}>
                      {packText(i.onHand, i.units)}{critical ? " (critical)" : low ? " (reorder)" : ""}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
