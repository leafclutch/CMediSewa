import Link from "next/link";
import { requireTenant, can } from "@/lib/auth/context";
import { deleteBlocks, getAlerts, itemPower, itemText, listItems, listStores, packText, stockInStore, type OpticalKind } from "@/lib/inventory/data";
import { AlertList } from "@/components/inventory/alert-list";
import { serviceClient } from "@/lib/supabase/service";
import { searchMatcher } from "@/lib/inventory/search";
import { OpeningStockForm } from "@/components/inventory/opening-stock-form";
import { FoundStockForm } from "@/components/inventory/found-stock-form";
import { DeleteItemLink } from "@/components/inventory/delete-item";
import { LotActions } from "@/components/inventory/lot-actions";
import { DisposalForm } from "@/components/inventory/disposal-form";
import { PageHeader, Panel } from "@/components/ui/primitives";
import { cn } from "@/lib/cn";

export const metadata = { title: "Stock" };
export const dynamic = "force-dynamic";

const KIND: Record<string, string> = { pharmacy: "Pharmacy", optical: "Optic", main: "Main store", quarantine: "Quarantine", emergency: "Emergency", department: "Department", branch: "Branch" };
const STORE_ORDER: Record<string, number> = { pharmacy: 0, optical: 1, main: 2, quarantine: 9 };
const OPT_KIND: Record<OpticalKind, string> = { glasses: "Glasses", lens: "Lens", accessory: "Accessory" };
const npr = (n: number) => `Rs. ${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const exp = (d: string | null) => (d ? new Intl.DateTimeFormat("en-GB", { month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`)) : "no expiry");

export default async function Stock({ searchParams }: { searchParams: Promise<{ store?: string; view?: string; q?: string; category?: string; company?: string; kind?: string }> }) {
  const ctx = await requireTenant({ operation: "admin.area", permission: "view_stock", allowPendingTenant: true, next: "/admin/stock" });
  const sp = await searchParams;
  const { stores: allStores } = await listStores(ctx.tenantId);
  const stores = allStores
    .filter((s) => s.is_active || s.id === sp.store)
    .sort((a, b) => (STORE_ORDER[a.kind] ?? 5) - (STORE_ORDER[b.kind] ?? 5) || a.name.localeCompare(b.name));
  const mode = ctx.stockMode;
  const store = stores.find((s) => s.id === sp.store)
    ?? (mode === "optical" ? stores.find((s) => s.kind === "optical") : stores.find((s) => s.kind === "pharmacy"))
    ?? stores.find((s) => s.kind === "optical" || s.kind === "pharmacy")
    ?? stores[0];
  if (!store) return <PageHeader title="Stock" subtitle="No stores yet." />;

  // In 'both' mode, Optic Storage shows the optical format and Pharmacy shows the medicine format automatically.
  const view: "medicines" | "optical" = store.kind === "optical" || mode === "optical"
    ? "optical"
    : store.kind === "pharmacy" || mode === "pharmacy"
      ? "medicines"
      : sp.view === "optical" ? "optical" : "medicines";
  const showViewTabs = mode === "both" && store.kind !== "pharmacy" && store.kind !== "optical";
  const openingMode = store.kind === "optical" ? "optical" : mode === "both" && store.kind === "pharmacy" ? "pharmacy" : mode;

  const [lots, items, { data: myAccess }, alerts] = await Promise.all([
    stockInStore(ctx.tenantId, store.id), listItems(ctx.tenantId),
    serviceClient().rpc("store_access", { p_tenant: ctx.tenantId, p_member: ctx.memberId, p_store: store.id }),
    getAlerts(ctx.tenantId, store.id),
  ]);
  const canPost = can(ctx, "manage_stock") && myAccess === "manage" && store.is_receiving;
  const quarantine = stores.find((s) => s.kind === "quarantine" && s.is_active) ?? null;
  const lotCan = {
    adjust: can(ctx, "manage_stock") && myAccess === "manage",
    block: can(ctx, "block_batches"),
    move: can(ctx, "transfer_stock") && (myAccess === "manage" || myAccess === "operate"),
    price: can(ctx, "set_prices"),
  };

  const byItem = new Map<string, typeof lots>();
  for (const l of lots) byItem.set(l.item_id, [...(byItem.get(l.item_id) ?? []), l]);
  const itemOf = new Map(items.map((i) => [i.id, i]));
  const allRows = [...byItem].map(([id, ls]) => ({ item: itemOf.get(id)!, lots: ls.sort((a, b) => (a.expiry_date ?? "9").localeCompare(b.expiry_date ?? "9")) }))
    .filter((r) => r.item);

  const q = String(sp.q ?? "").trim().toLowerCase().slice(0, 60);
  const fCat = String(sp.category ?? "").trim();
  const fComp = String(sp.company ?? "").trim();
  const fKind = String(sp.kind ?? "all").trim();

  const opticalRowsAll = store.kind === "optical" ? allRows : allRows.filter((r) => Boolean(r.item.optical));
  const optCategories = [...new Set(opticalRowsAll.map((r) => r.item.category).filter(Boolean) as string[])].sort();
  const optCompanies = [...new Set(opticalRowsAll.map((r) => r.item.manufacturer).filter(Boolean) as string[])].sort();

  const hit = searchMatcher(q);
  const rows = view === "optical"
    ? opticalRowsAll
        .filter(({ item }) => {
          if (fKind !== "all" && item.optical?.product_kind !== fKind) return false;
          if (fCat && (item.category ?? "") !== fCat) return false;
          if (fComp && (item.manufacturer ?? "") !== fComp) return false;
          return hit(itemText(item), itemPower(item));
        })
        .sort((a, b) =>
          (a.item.category ?? "zzz").localeCompare(b.item.category ?? "zzz") ||
          (a.item.manufacturer ?? "zzz").localeCompare(b.item.manufacturer ?? "zzz") ||
          (a.item.optical?.product_name ?? a.item.name).localeCompare(b.item.optical?.product_name ?? b.item.name) ||
          (a.item.optical?.sort_order ?? 0) - (b.item.optical?.sort_order ?? 0) ||
          (a.item.optical?.variant_label ?? "").localeCompare(b.item.optical?.variant_label ?? ""),
        )
    : (showViewTabs ? allRows.filter((r) => !r.item.optical) : allRows)
        .sort((a, b) => a.item.name.localeCompare(b.item.name));

  // Delete is offered only on items that were never bought or sold (D-169).
  const canDelete = can(ctx, "manage_items") && lotCan.adjust;
  const blocks = canDelete ? await deleteBlocks(ctx.tenantId, rows.map((r) => r.item.id)) : {};
  const deletable = (id: string) => canDelete && !blocks[id];

  const shownLots = rows.flatMap((r) => r.lots);
  const value = shownLots.reduce((s, l) => s + l.qty_on_hand * l.unit_cost_base, 0);
  const saleValue = shownLots.reduce((s, l) => s + l.qty_on_hand * l.sale_price_base, 0);
  const expired = shownLots.filter((l) => l.expired).length, near = shownLots.filter((l) => l.near_expiry).length;
  const opticalHasExpiry = view === "optical" && shownLots.some((l) => l.expiry_date !== null || (l.batch_no && l.batch_no !== "NA"));

  return (
    <>
      <PageHeader
        title={store.kind === "optical" ? store.name : view === "optical" ? "Shop stock" : "Stock"}
        subtitle={`${store.name}: ${rows.length} ${view === "optical" ? "variants" : "items"}, ${npr(value)} at cost, ${npr(saleValue)} at sale price${expired ? `, ${expired} expired lots` : ""}${near ? `, ${near} near expiry` : ""}.`}
      />
      <nav aria-label="Stores" className="mb-5 flex flex-wrap gap-2">
        {stores.map((s) => {
          const kindLabel = KIND[s.kind] ?? s.kind;
          const showKind = !s.name.toLowerCase().includes(kindLabel.toLowerCase());
          return (
            <Link key={s.id} href={`/admin/stock?store=${s.id}`} className={cn("rounded-control border px-3 py-2 text-sm", s.id === store.id ? "border-pine bg-pine-tint font-medium text-pine-deep" : "border-line-strong")}>
              {s.name}{showKind ? <span className="text-ink-faint"> {kindLabel}</span> : null}
            </Link>
          );
        })}
        <span className="mx-1 self-center text-line-strong" aria-hidden>|</span>
        <Link href={`/admin/stock/counts?store=${store.id}`} className="rounded-control border border-line-strong px-3 py-2 text-sm">Stock count</Link>
        <Link href="/admin/stock/reorder" className="rounded-control border border-line-strong px-3 py-2 text-sm">Reorder</Link>
        {mode !== "optical" && store.kind !== "optical" ? <Link href="/admin/stock/recalls" className="rounded-control border border-line-strong px-3 py-2 text-sm">Recalls</Link> : null}
      </nav>

      {showViewTabs ? (
        <nav aria-label="Stock type" className="mb-5 flex gap-1 border-b border-line">
          <Link href={`/admin/stock?store=${store.id}&view=medicines`} aria-current={view === "medicines" ? "page" : undefined}
            className={cn("border-b-2 px-4 py-2", view === "medicines" ? "border-pine font-medium text-pine-deep" : "border-transparent text-ink-soft hover:text-ink")}>Medicines</Link>
          <Link href={`/admin/stock?store=${store.id}&view=optical`} aria-current={view === "optical" ? "page" : undefined}
            className={cn("border-b-2 px-4 py-2", view === "optical" ? "border-pine font-medium text-pine-deep" : "border-transparent text-ink-soft hover:text-ink")}>Glasses &amp; lenses</Link>
        </nav>
      ) : null}

      <div className="space-y-6">
        {alerts.length ? (
          <Panel title="Needs attention" aside={<span className="text-sm text-ink-faint">{alerts.filter((a) => a.severity === "critical").length} urgent</span>} flush>
            <AlertList alerts={alerts} />
          </Panel>
        ) : null}

        {view === "optical" ? (
          <>
            {opticalRowsAll.length > 0 ? (
              <form className="flex flex-wrap items-end gap-2" action="/admin/stock">
                <input type="hidden" name="store" value={store.id} />
                {mode === "both" ? <input type="hidden" name="view" value="optical" /> : null}
                <input name="q" defaultValue={sp.q ?? ""} placeholder="Filter by category, company, glass/lens, frame or power"
                  className="min-w-56 flex-1 rounded-control border border-line-strong bg-surface px-3 py-2 text-sm" />
                <select name="kind" defaultValue={fKind} aria-label="Type" className="rounded-control border border-line-strong bg-surface px-3 py-2 text-sm">
                  <option value="all">All types</option>
                  <option value="glasses">Glasses / Frames</option>
                  <option value="lens">Lenses</option>
                  <option value="accessory">Accessories</option>
                </select>
                {optCategories.length ? (
                  <select name="category" defaultValue={fCat} aria-label="Category" className="rounded-control border border-line-strong bg-surface px-3 py-2 text-sm">
                    <option value="">All categories</option>
                    {optCategories.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                ) : null}
                {optCompanies.length ? (
                  <select name="company" defaultValue={fComp} aria-label="Company" className="rounded-control border border-line-strong bg-surface px-3 py-2 text-sm">
                    <option value="">All companies</option>
                    {optCompanies.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                ) : null}
                <button className="rounded-control border border-line-strong bg-surface px-3.5 py-2 text-sm font-medium hover:bg-sunken">Filter</button>
                {(q || fCat || fComp || fKind !== "all") ? (
                  <Link href={`/admin/stock?store=${store.id}${mode === "both" ? "&view=optical" : ""}`} className="px-2 py-2 text-sm text-pine hover:underline">Reset</Link>
                ) : null}
              </form>
            ) : null}

            <Panel title="On the shelf" aside={<span className="text-sm text-ink-faint">Category · Company · Glasses / Lens · Frames / Power</span>} flush>
              {rows.length === 0 ? (
                <p className="px-5 py-4 text-ink-soft">
                  {q || fCat || fComp || fKind !== "all" ? "No optical stock matches those filters." : `Nothing in this store yet.${canPost ? " Enter opening stock below." : ""}`}
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[54rem] text-left text-[0.95rem]">
                    <thead className="text-sm text-ink-faint">
                      <tr>
                        <th className="px-5 py-2 font-medium">Category</th>
                        <th className="py-2 font-medium">Company</th>
                        <th className="py-2 font-medium">Glasses / Lens</th>
                        <th className="py-2 font-medium">Frame / Power</th>
                        {opticalHasExpiry ? <th className="py-2 font-medium">Batch / Expiry</th> : null}
                        <th className="py-2 text-right font-medium">Quantity</th>
                        <th className="py-2 pl-4 text-right font-medium">Cost value</th>
                        <th className="py-2 pl-4 text-right font-medium">Sale value</th>
                        <th className="py-2 pl-4 text-right font-medium">MRP / unit</th>
                        <th className="px-5 py-2 text-right font-medium"><span className="sr-only">Actions</span></th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map(({ item, lots: ls }) => ls.map((l, n) => (
                        <tr key={l.batch_id} className={cn(n === 0 && "border-t border-line")}>
                          <td className="px-5 py-2 align-top text-sm">{n === 0 ? (item.category ?? <span className="text-ink-faint">—</span>) : null}</td>
                          <td className="py-2 align-top text-sm font-medium">{n === 0 ? (item.manufacturer ?? <span className="font-normal text-ink-faint">—</span>) : null}</td>
                          <td className="py-2 align-top">
                            {n === 0 ? (
                              <>
                                <span className="font-medium">{item.optical?.product_name ?? item.name}</span>
                                <span className="block text-xs text-ink-faint">{item.optical ? OPT_KIND[item.optical.product_kind] : ""}</span>
                              </>
                            ) : null}
                          </td>
                          <td className="py-2 align-top">
                            {n === 0 ? (
                              <>
                                <span className="inline-block rounded-control bg-sunken px-2 py-0.5 text-sm font-medium">{item.optical?.variant_label ?? "—"}</span>
                                {l.status !== "active" ? <span className="ml-1 rounded bg-alert-tint px-1 text-xs text-alert">{l.status}</span> : null}
                              </>
                            ) : (
                              <span className="text-xs text-ink-faint">lot {n + 1}{l.status !== "active" ? ` (${l.status})` : ""}</span>
                            )}
                          </td>
                          {opticalHasExpiry ? (
                            <td className={cn("py-2 text-sm", l.expired ? "font-semibold text-alert" : l.critical_expiry ? "text-alert" : l.near_expiry ? "text-warn" : "text-ink-soft")}>
                              {l.batch_no !== "NA" || l.expiry_date
                                ? `${l.batch_no !== "NA" ? l.batch_no : ""}${l.batch_no !== "NA" && l.expiry_date ? " · " : ""}${l.expiry_date ? exp(l.expiry_date) : ""}`
                                : "—"}
                            </td>
                          ) : null}
                          <td className="py-2 text-right text-sm tabular-nums">{packText(l.qty_on_hand, item.units)}</td>
                          <td className="py-2 pl-4 text-right text-sm tabular-nums">{npr(l.qty_on_hand * l.unit_cost_base)}</td>
                          <td className="py-2 pl-4 text-right text-sm tabular-nums">{npr(l.qty_on_hand * l.sale_price_base)}</td>
                          <td className="py-2 pl-4 text-right text-sm tabular-nums">{l.mrp_base !== null ? <>{npr(l.mrp_base)}<span className="text-ink-faint"> / {item.units.find((u) => u.is_base)?.name}</span></> : "—"}</td>
                          <td className="px-5 py-2 align-top">
                            <LotActions storeId={store.id} quarantineId={quarantine?.id ?? null} isQuarantine={store.kind === "quarantine"} can={lotCan}
                              baseUnitId={item.units.find((u) => u.is_base)!.id} baseUnit={item.units.find((u) => u.is_base)!.name}
                              lot={{ batch_id: l.batch_id, item_id: l.item_id, batch_no: l.batch_no, qty_on_hand: l.qty_on_hand, status: l.status, expired: l.expired,
                                cost: l.unit_cost_base, mrp: l.mrp_base, sale: l.sale_price_base }} units={item.units} />
                            {n === 0 && deletable(item.id) ? <DeleteItemLink itemId={item.id} name={item.name} inStock={item.onHand > 0 ? packText(item.onHand, item.units) : null} /> : null}
                          </td>
                        </tr>
                      )))}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>
          </>
        ) : (
          <Panel title="On the shelf" aside={<span className="text-sm text-ink-faint">Earliest expiry first; sales take the earliest sellable lot</span>} flush>
            {rows.length === 0 ? <p className="px-5 py-4 text-ink-soft">Nothing in this store yet.{canPost ? " Enter opening stock below." : ""}</p> : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[50rem] text-left text-[0.95rem]">
                  <thead className="text-sm text-ink-faint"><tr>
                    <th className="px-5 py-2 font-medium">Item</th><th className="py-2 font-medium">Batch</th><th className="py-2 font-medium">Expiry</th>
                    <th className="py-2 text-right font-medium">Quantity</th><th className="py-2 pl-4 text-right font-medium">Cost value</th><th className="py-2 pl-4 text-right font-medium">Sale value</th><th className="py-2 pl-4 text-right font-medium">MRP / unit</th><th className="px-5 py-2 text-right font-medium"><span className="sr-only">Actions</span></th></tr></thead>
                  <tbody>
                    {rows.map(({ item, lots: ls }) => ls.map((l, n) => (
                      <tr key={l.batch_id} className={cn(n === 0 && "border-t border-line")}>
                        <td className="px-5 py-2 align-top">{n === 0 ? <><span className="font-medium">{item.name}</span><span className="block text-xs text-ink-faint">total {packText(ls.reduce((s, x) => s + x.qty_on_hand, 0), item.units)}</span></> : null}</td>
                        <td className="py-2 font-mono text-sm">{l.batch_no}{l.status !== "active" ? <span className="ml-1 rounded bg-alert-tint px-1 text-xs text-alert">{l.status}</span> : null}</td>
                        <td className={cn("py-2 text-sm", l.expired ? "font-semibold text-alert" : l.critical_expiry ? "text-alert" : l.near_expiry ? "text-warn" : "")}>
                          {exp(l.expiry_date)}{l.expired ? " (expired)" : l.near_expiry ? " (soon)" : ""}</td>
                        <td className="py-2 text-right text-sm">{packText(l.qty_on_hand, item.units)}</td>
                        <td className="py-2 pl-4 text-right text-sm tabular-nums">{npr(l.qty_on_hand * l.unit_cost_base)}</td>
                        <td className="py-2 pl-4 text-right text-sm tabular-nums">{npr(l.qty_on_hand * l.sale_price_base)}</td>
                        <td className="py-2 pl-4 text-right text-sm tabular-nums">{l.mrp_base !== null ? <>{npr(l.mrp_base)}<span className="text-ink-faint"> / {item.units.find((u) => u.is_base)?.name}</span></> : "—"}</td>
                        <td className="px-5 py-2 align-top">
                          <LotActions storeId={store.id} quarantineId={quarantine?.id ?? null} isQuarantine={store.kind === "quarantine"} can={lotCan}
                            baseUnitId={item.units.find((u) => u.is_base)!.id} baseUnit={item.units.find((u) => u.is_base)!.name}
                            lot={{ batch_id: l.batch_id, item_id: l.item_id, batch_no: l.batch_no, qty_on_hand: l.qty_on_hand, status: l.status, expired: l.expired,
                                cost: l.unit_cost_base, mrp: l.mrp_base, sale: l.sale_price_base }} units={item.units} />
                          {n === 0 && deletable(item.id) ? <DeleteItemLink itemId={item.id} name={item.name} inStock={item.onHand > 0 ? packText(item.onHand, item.units) : null} /> : null}
                        </td>
                      </tr>
                    )))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        )}

        {store.kind === "quarantine" && can(ctx, "dispose_stock") && myAccess === "manage" && lots.length ? (
          <Panel title="Dispose" aside={<span className="text-sm text-ink-faint">Expired, damaged or recalled stock leaving the clinic</span>}>
            <DisposalForm storeId={store.id} lots={allRows.flatMap(({ item, lots: ls }) => ls.map((l) => ({
              batch_id: l.batch_id, label: `${item.name}${l.batch_no !== "NA" ? `, batch ${l.batch_no}` : ""}`, qty: l.qty_on_hand, unit: item.units.find((u) => u.is_base)!.name })))} />
          </Panel>
        ) : null}

        {canPost && store.kind !== "quarantine" ? (
          <Panel title="Opening stock" aside={<span className="text-sm text-ink-faint">Day-one stock for {store.name}. Later stock comes in through Purchases.</span>}>
            {items.length === 0 ? <p className="text-ink-soft">Add your items first in <Link href={openingMode === "optical" ? "/admin/medicines/optical/new" : "/admin/medicines"} className="text-pine underline">{openingMode === "optical" ? "Products" : "Medicines"}</Link>.</p>
              : <OpeningStockForm storeId={store.id} storeName={store.name} stockMode={openingMode} />}
          </Panel>
        ) : null}

        {canPost && store.kind !== "quarantine" && items.length ? (
          <Panel title="Found stock" aside={<span className="text-sm text-ink-faint">Stock on the shelf in {store.name} with no lot on file</span>}>
            <FoundStockForm storeId={store.id} scope={openingMode === "optical" ? "optical" : openingMode === "pharmacy" ? "pharmacy" : "all"} />
          </Panel>
        ) : null}
      </div>
    </>
  );
}
