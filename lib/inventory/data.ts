import "server-only";
import { serviceClient } from "@/lib/supabase/service";
import { allPages } from "@/lib/supabase/read-all";
import { variantPower, type Power } from "@/lib/inventory/lens-power";
import { searchMatcher } from "@/lib/inventory/search";

// Read side of inventory (B5a). Tenant id always from requireTenant(); joins done here.

function rows<T>(r: { data: unknown; error: { message: string } | null }, what: string): T[] {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return (r.data ?? []) as T[];
}

export type Unit = { id: string; name: string; factor_to_base: number; is_base: boolean; can_purchase: boolean; can_sell: boolean };
export type OpticalKind = "glasses" | "lens" | "accessory";
export type LensDesign = "single_vision" | "bifocal" | "progressive";
export type OpticalMeta = {
  product_id: string; product_kind: OpticalKind; product_name: string; variant_label: string; sort_order: number;
  frame_color: string | null; frame_size: string | null; frame_material: string | null; frame_rim: string | null;
  power_sph: number | null; power_cyl: number | null; power_add: number | null; lens_index: string | null; lens_coating: string | null;
};
export type ItemRow = {
  id: string; item_code: string; item_type: string; name: string; is_active: boolean; generic: string | null; strength: string | null;
  dosage_form: string | null; schedule_class: string | null; category: string | null; manufacturer: string | null;
  reorder_level: number | null; min_stock_level: number | null; track_expiry: boolean; units: Unit[]; onHand: number;
  optical: OpticalMeta | null;
};

/** "2 box + 3 strip + 4 tab" style, largest sellable unit first; base units otherwise. */
export function packText(qtyBase: number, units: Unit[]): string {
  const sorted = [...units].sort((a, b) => b.factor_to_base - a.factor_to_base);
  if (sorted.length <= 1) return `${trim(qtyBase)} ${sorted[0]?.name ?? ""}`.trim();
  let left = qtyBase;
  const parts: string[] = [];
  for (const u of sorted) {
    const n = u.is_base ? left : Math.floor(left / u.factor_to_base + 1e-9);
    if (n > 0) { parts.push(`${trim(n)} ${u.name}`); left = Math.round((left - n * u.factor_to_base) * 1000) / 1000; }
  }
  return parts.join(" + ") || `0 ${sorted.at(-1)!.name}`;
}
const trim = (n: number) => Number(n.toFixed(3)).toString();

type VariantRecord = {
  item_id: string; product_id: string; variant_label: string; sort_order: number; frame_color: string | null; frame_size: string | null; frame_material: string | null; frame_rim: string | null;
  power_sph: number | null; power_cyl: number | null; power_add: number | null; thickness_mm: number | null; lens_index: string | null; lens_coating: string | null;
};
const num = (v: number | null) => (v === null ? null : Number(v));
/** Every frame / power of the clinic, in form order. */
const allVariants = async (tenantId: string) => (await allPages<VariantRecord>((a, b) => serviceClient().from("optical_variant_details")
  .select("item_id, product_id, variant_label, sort_order, frame_color, frame_size, frame_material, frame_rim, power_sph, power_cyl, power_add, thickness_mm, lens_index, lens_coating")
  .eq("tenant_id", tenantId).order("product_id").order("sort_order").order("item_id").range(a, b), "optical variants"))
  .map((v) => ({ ...v, power_sph: num(v.power_sph), power_cyl: num(v.power_cyl), power_add: num(v.power_add), thickness_mm: num(v.thickness_mm) }));
/** What is on hand per item, across all stores. */
export async function onHandByItem(tenantId: string): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const b of await allPages<{ item_id: string; qty_on_hand: number }>((a, z) => serviceClient().from("stock_balances").select("item_id, qty_on_hand").eq("tenant_id", tenantId)
    .order("batch_id").order("store_id").range(a, z), "balances")) out.set(b.item_id, (out.get(b.item_id) ?? 0) + Number(b.qty_on_hand));
  return out;
}

/** The lens power of an item, for searching; null for anything else. */
export const itemPower = (i: { optical: OpticalMeta | null }): Power | null => (i.optical?.product_kind === "lens" ? variantPower(i.optical) : null);
export const itemText = (i: ItemRow) => `${i.name} ${i.item_code} ${i.generic ?? ""} ${i.strength ?? ""} ${i.category ?? ""} ${i.manufacturer ?? ""} ${i.optical?.product_name ?? ""} ${i.optical?.variant_label ?? ""} ${i.optical?.lens_index ?? ""}`;

/** The whole catalogue (or what matches `q`), however long it is. */
export async function listItems(tenantId: string, q = ""): Promise<ItemRow[]> {
  const db = serviceClient();
  type Rec = { id: string; item_code: string; item_type: string; name: string; is_active: boolean; category_id: string | null; manufacturer_id: string | null; reorder_level: number | null; min_stock_level: number | null; track_expiry: boolean };
  type Named = { id: string; name: string };
  const names = (table: string) => allPages<Named>((a, b) => db.from(table).select("id, name").eq("tenant_id", tenantId).order("id").range(a, b), table).then((l) => new Map(l.map((x) => [x.id, x.name])));
  const [items, unitsAll, meds, gens, cats, mans, onHand, ovs, ops, codes] = await Promise.all([
    allPages<Rec>((a, b) => db.from("inventory_items").select("id, item_code, item_type, name, is_active, category_id, manufacturer_id, reorder_level, min_stock_level, track_expiry")
      .eq("tenant_id", tenantId).is("deleted_at", null).order("name").order("id").range(a, b), "items"),
    allPages<Unit & { item_id: string }>((a, b) => db.from("item_units").select("id, item_id, name, factor_to_base, is_base, can_purchase, can_sell").eq("tenant_id", tenantId).order("id").range(a, b), "units"),
    allPages<{ item_id: string; generic_id: string | null; strength_value: number | null; strength_unit: string | null; strength_text: string | null; dosage_form: string; schedule_class: string }>((a, b) =>
      db.from("medicine_details").select("item_id, generic_id, strength_value, strength_unit, strength_text, dosage_form, schedule_class").eq("tenant_id", tenantId).order("item_id").range(a, b), "medicine"),
    names("generics"), names("item_categories"), names("manufacturers"),
    onHandByItem(tenantId), allVariants(tenantId),
    allPages<{ id: string; product_kind: OpticalKind; name: string; lens_index: string | null; lens_coating: string | null }>((a, b) =>
      db.from("optical_products").select("id, product_kind, name, lens_index, lens_coating").eq("tenant_id", tenantId).is("deleted_at", null).order("id").range(a, b), "optical products"),
    q.trim() ? allPages<{ item_id: string; barcode: string }>((a, b) => db.from("item_barcodes").select("item_id, barcode").eq("tenant_id", tenantId).order("id").range(a, b), "barcodes") : Promise.resolve([]),
  ]);
  const units = new Map<string, Unit[]>();
  for (const { item_id, ...u } of unitsAll) units.set(item_id, [...(units.get(item_id) ?? []), { ...u, factor_to_base: Number(u.factor_to_base) }]);
  const medOf = new Map(meds.map((m) => [m.item_id, m]));
  const prodOf = new Map(ops.map((p) => [p.id, p]));
  const varOf = new Map(ovs.map((v) => [v.item_id, v]));
  const barcodes = new Map<string, string>();
  for (const c of codes) barcodes.set(c.item_id, `${barcodes.get(c.item_id) ?? ""} ${c.barcode}`);
  const all = items.map((i): ItemRow => {
    const m = medOf.get(i.id);
    const v = varOf.get(i.id);
    const p = v ? prodOf.get(v.product_id) : undefined;
    return {
      id: i.id, item_code: i.item_code, item_type: i.item_type, name: i.name, is_active: i.is_active,
      generic: m?.generic_id ? gens.get(m.generic_id) ?? null : null,
      strength: m ? (m.strength_text ?? (m.strength_value ? `${Number(m.strength_value)} ${m.strength_unit ?? ""}`.trim() : null)) : null,
      dosage_form: m?.dosage_form ?? null, schedule_class: m?.schedule_class ?? null,
      category: i.category_id ? cats.get(i.category_id) ?? null : null, manufacturer: i.manufacturer_id ? mans.get(i.manufacturer_id) ?? null : null,
      reorder_level: num(i.reorder_level), min_stock_level: num(i.min_stock_level), track_expiry: Boolean(i.track_expiry),
      units: (units.get(i.id) ?? []).sort((a, b) => a.factor_to_base - b.factor_to_base),
      onHand: onHand.get(i.id) ?? 0,
      optical: v && p ? {
        product_id: v.product_id, product_kind: p.product_kind, product_name: p.name, variant_label: v.variant_label, sort_order: v.sort_order,
        frame_color: v.frame_color, frame_size: v.frame_size, frame_material: v.frame_material, frame_rim: v.frame_rim,
        power_sph: v.power_sph, power_cyl: v.power_cyl, power_add: v.power_add,
        lens_index: p.lens_index ?? v.lens_index, lens_coating: p.lens_coating ?? v.lens_coating,
      } : null,
    };
  });
  if (!q.trim()) return all;
  const hit = searchMatcher(q);
  return all.filter((i) => hit(`${itemText(i)} ${barcodes.get(i.id) ?? ""}`, itemPower(i)));
}

export type DeleteBlock = "purchases" | "sales" | "busy";
/** Why items can't be deleted (D-169), by item id. An item that is not in it can be deleted. */
export async function deleteBlocks(tenantId: string, itemIds: string[]): Promise<Record<string, DeleteBlock>> {
  if (!itemIds.length) return {};
  const { data, error } = await serviceClient().rpc("item_delete_blocks", { p_tenant: tenantId, p_items: itemIds });
  if (error) throw new Error(`delete check: ${error.message}`);
  return data as Record<string, DeleteBlock>;
}

export type ItemDetail = {
  id: string; item_type: string; name: string; sku: string | null; tax_category: string; category: string | null; manufacturer: string | null;
  min_stock_level: number | null; reorder_level: number | null; reorder_qty: number | null; max_stock_level: number | null;
  allow_loose_sale: boolean; storage_condition: string; is_returnable_to_vendor: boolean; is_active: boolean; notes: string | null;
  generic: string | null; strength_value: number | null; strength_unit: string | null; strength_text: string | null; dosage_form: string | null;
  route: string | null; schedule_class: string | null; dda_registration_no: string | null; pack_description: string | null;
  units: Unit[]; barcodes: { barcode: string; unit: string }[]; default_purchase_unit: string | null; default_sale_unit: string | null; hasStock: boolean;
  opticalProductId: string | null;
};
export async function getItem(tenantId: string, id: string): Promise<ItemDetail | null> {
  const db = serviceClient();
  const { data: i } = await db.from("inventory_items").select("*").eq("tenant_id", tenantId).eq("id", id).is("deleted_at", null).maybeSingle();
  if (!i) return null;
  const it = i as Record<string, unknown> & { category_id: string | null; manufacturer_id: string | null; default_purchase_unit_id: string | null; default_sale_unit_id: string | null };
  const [u, md, bc, cat, man, lots, ov] = await Promise.all([
    db.from("item_units").select("id, name, factor_to_base, is_base, can_purchase, can_sell").eq("item_id", id),
    db.from("medicine_details").select("*").eq("item_id", id).maybeSingle(),
    db.from("item_barcodes").select("barcode, unit_id").eq("item_id", id),
    it.category_id ? db.from("item_categories").select("name").eq("id", it.category_id).single() : Promise.resolve({ data: null }),
    it.manufacturer_id ? db.from("manufacturers").select("name").eq("id", it.manufacturer_id).single() : Promise.resolve({ data: null }),
    db.from("item_batches").select("id", { count: "exact", head: true }).eq("item_id", id),
    db.from("optical_variant_details").select("product_id").eq("tenant_id", tenantId).eq("item_id", id).maybeSingle(),
  ]);
  const units = rows<Unit>(u, "units").map((x) => ({ ...x, factor_to_base: Number(x.factor_to_base) })).sort((a, b) => a.factor_to_base - b.factor_to_base);
  const m = md.data as Record<string, unknown> | null;
  const gen = m?.generic_id ? (await db.from("generics").select("name").eq("id", m.generic_id as string).single()).data as { name: string } | null : null;
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return {
    id, item_type: it.item_type as string, name: it.name as string, sku: it.sku as string | null, tax_category: it.tax_category as string,
    category: (cat.data as { name: string } | null)?.name ?? null, manufacturer: (man.data as { name: string } | null)?.name ?? null,
    min_stock_level: num(it.min_stock_level), reorder_level: num(it.reorder_level), reorder_qty: num(it.reorder_qty), max_stock_level: num(it.max_stock_level),
    allow_loose_sale: it.allow_loose_sale as boolean, storage_condition: it.storage_condition as string, is_returnable_to_vendor: it.is_returnable_to_vendor as boolean,
    is_active: it.is_active as boolean, notes: it.notes as string | null,
    generic: gen?.name ?? null, strength_value: num(m?.strength_value), strength_unit: (m?.strength_unit as string) ?? null, strength_text: (m?.strength_text as string) ?? null,
    dosage_form: (m?.dosage_form as string) ?? null, route: (m?.route as string) ?? null, schedule_class: (m?.schedule_class as string) ?? null,
    dda_registration_no: (m?.dda_registration_no as string) ?? null, pack_description: (m?.pack_description as string) ?? null,
    units, barcodes: ((bc.data ?? []) as { barcode: string; unit_id: string }[]).map((b) => ({ barcode: b.barcode, unit: units.find((x) => x.id === b.unit_id)?.name ?? "" })),
    default_purchase_unit: units.find((x) => x.id === it.default_purchase_unit_id)?.name ?? null, default_sale_unit: units.find((x) => x.id === it.default_sale_unit_id)?.name ?? null,
    hasStock: (lots.count ?? 0) > 0,
    opticalProductId: (ov.data as { product_id: string } | null)?.product_id ?? null,
  };
}

// ── Optical / Glass shop products & variants (D-164) ─────────────────────────
export type OpticalVariantRow = {
  item_id: string; item_code: string; variant_label: string; sort_order: number; sku: string | null; barcode: string | null;
  reorder_level: number | null; min_stock_level: number | null; is_active: boolean; onHand: number; hasStock: boolean;
  unit_id: string; unit_name: string;
  frame_color: string | null; frame_size: string | null; frame_material: string | null; frame_rim: string | null;
  power_sph: number | null; power_cyl: number | null; power_add: number | null; thickness_mm: number | null; lens_index: string | null; lens_coating: string | null;
};
export type OpticalProductRow = {
  id: string; product_kind: OpticalKind; category: string | null; company: string | null; name: string;
  default_unit_name: string; track_expiry: boolean; tax_category: string; notes: string | null; is_active: boolean;
  lens_design: LensDesign | null; lens_index: string | null; diameter_mm: number | null; lens_coating: string | null; model_code: string | null;
  hasStock: boolean; totalOnHand: number; variants: OpticalVariantRow[];
};

export async function listOpticalProducts(tenantId: string, filters?: { q?: string; category?: string; company?: string; kind?: string }): Promise<OpticalProductRow[]> {
  const db = serviceClient();
  type Prod = Omit<OpticalProductRow, "category" | "company" | "hasStock" | "totalOnHand" | "variants"> & { category_id: string | null; manufacturer_id: string | null };
  const names = (table: string) => allPages<{ id: string; name: string }>((a, b) => db.from(table).select("id, name").eq("tenant_id", tenantId).order("id").range(a, b), table).then((l) => new Map(l.map((x) => [x.id, x.name])));
  const prods = await allPages<Prod>((a, b) => db.from("optical_products")
    .select("id, product_kind, category_id, manufacturer_id, name, default_unit_name, track_expiry, tax_category, notes, is_active, lens_design, lens_index, diameter_mm, lens_coating, model_code")
    .eq("tenant_id", tenantId).is("deleted_at", null).order("name").order("id").range(a, b), "optical products");
  if (!prods.length) return [];
  const optical = ["optical_frame", "optical_lens", "optical_accessory"];
  const [cats, mans, ovs, its, unitRows, codes, onHand, lots] = await Promise.all([
    names("item_categories"), names("manufacturers"), allVariants(tenantId),
    allPages<{ id: string; item_code: string; sku: string | null; reorder_level: number | null; min_stock_level: number | null; is_active: boolean }>((a, b) =>
      db.from("inventory_items").select("id, item_code, sku, reorder_level, min_stock_level, is_active").eq("tenant_id", tenantId).in("item_type", optical).order("id").range(a, b), "items"),
    allPages<{ id: string; item_id: string; name: string }>((a, b) => db.from("item_units").select("id, item_id, name").eq("tenant_id", tenantId).eq("is_base", true).order("id").range(a, b), "units"),
    allPages<{ item_id: string; barcode: string }>((a, b) => db.from("item_barcodes").select("item_id, barcode").eq("tenant_id", tenantId).order("id").range(a, b), "barcodes"),
    onHandByItem(tenantId),
    allPages<{ item_id: string }>((a, b) => db.from("item_batches").select("item_id").eq("tenant_id", tenantId).order("id").range(a, b), "lots"),
  ]);
  const itMap = new Map(its.map((x) => [x.id, x]));
  const unitMap = new Map(unitRows.map((x) => [x.item_id, x]));
  const bcMap = new Map(codes.map((x) => [x.item_id, x.barcode]));
  const stocked = new Set(lots.map((x) => x.item_id));
  const byProduct = new Map<string, typeof ovs>();
  for (const v of ovs) (byProduct.get(v.product_id) ?? byProduct.set(v.product_id, []).get(v.product_id)!).push(v);

  const q = (filters?.q ?? "").trim();
  const hit = searchMatcher(q);
  const fCat = (filters?.category ?? "").trim().toLowerCase();
  const fComp = (filters?.company ?? "").trim().toLowerCase();
  const fKind = (filters?.kind ?? "").trim().toLowerCase();

  return prods.map((p) => {
    const category = p.category_id ? cats.get(p.category_id) ?? null : null;
    const company = p.manufacturer_id ? mans.get(p.manufacturer_id) ?? null : null;
    const variants: OpticalVariantRow[] = (byProduct.get(p.id) ?? []).map((v) => {
      const it = itMap.get(v.item_id);
      const u = unitMap.get(v.item_id);
      return {
        item_id: v.item_id, item_code: it?.item_code ?? "", variant_label: v.variant_label, sort_order: v.sort_order,
        sku: it?.sku ?? null, barcode: bcMap.get(v.item_id) ?? null,
        reorder_level: it?.reorder_level === null || it?.reorder_level === undefined ? null : Number(it.reorder_level),
        min_stock_level: it?.min_stock_level === null || it?.min_stock_level === undefined ? null : Number(it.min_stock_level),
        is_active: it?.is_active ?? true, onHand: onHand.get(v.item_id) ?? 0, hasStock: stocked.has(v.item_id),
        unit_id: u?.id ?? "", unit_name: u?.name ?? p.default_unit_name,
        frame_color: v.frame_color, frame_size: v.frame_size, frame_material: v.frame_material, frame_rim: v.frame_rim,
        power_sph: v.power_sph, power_cyl: v.power_cyl, power_add: v.power_add, thickness_mm: v.thickness_mm,
        lens_index: v.lens_index, lens_coating: v.lens_coating,
      };
    });
    return {
      id: p.id, product_kind: p.product_kind, category, company, name: p.name, default_unit_name: p.default_unit_name,
      track_expiry: p.track_expiry, tax_category: p.tax_category, notes: p.notes, is_active: p.is_active,
      lens_design: p.lens_design, lens_index: p.lens_index, diameter_mm: num(p.diameter_mm), lens_coating: p.lens_coating, model_code: p.model_code,
      hasStock: variants.some((v) => v.hasStock),
      totalOnHand: variants.reduce((s, v) => s + v.onHand, 0),
      variants,
    };
  }).filter((p) => {
    if (fKind && fKind !== "all" && p.product_kind !== fKind) return false;
    if (fCat && (p.category ?? "").toLowerCase() !== fCat) return false;
    if (fComp && (p.company ?? "").toLowerCase() !== fComp) return false;
    if (q) {
      const head = `${p.category ?? ""} ${p.company ?? ""} ${p.name} ${p.product_kind} ${p.lens_index ?? ""} ${p.lens_coating ?? ""} ${p.model_code ?? ""}`;
      if (!p.variants.some((v) => hit(`${head} ${v.variant_label} ${v.item_code} ${v.barcode ?? ""} ${v.sku ?? ""}`, p.product_kind === "lens" ? variantPower(v) : null))) return false;
    }
    return true;
  }).sort((a, b) => (a.category ?? "zzz").localeCompare(b.category ?? "zzz") || (a.company ?? "zzz").localeCompare(b.company ?? "zzz") || a.name.localeCompare(b.name));
}

export async function getOpticalProduct(tenantId: string, productId: string): Promise<OpticalProductRow | null> {
  const all = await listOpticalProducts(tenantId);
  return all.find((p) => p.id === productId) ?? null;
}

export async function masterLists(tenantId: string) {
  const db = serviceClient();
  const [g, c, m] = await Promise.all([
    db.from("generics").select("name").eq("tenant_id", tenantId).order("name").limit(2000),
    db.from("item_categories").select("name").eq("tenant_id", tenantId).order("name"),
    db.from("manufacturers").select("name").eq("tenant_id", tenantId).order("name").limit(2000),
  ]);
  const names = (r: { data: unknown }) => ((r.data ?? []) as { name: string }[]).map((x) => x.name);
  return { generics: names(g), categories: names(c), manufacturers: names(m) };
}

export type StoreRow = { id: string; code: string; name: string; kind: string; is_sellable: boolean; is_receiving: boolean; is_active: boolean };
export async function listStores(tenantId: string) {
  const db = serviceClient();
  const [s, sm, m] = await Promise.all([
    db.from("stores").select("id, code, name, kind, is_sellable, is_receiving, is_active").eq("tenant_id", tenantId).order("name"),
    db.from("store_members").select("store_id, member_id, access").eq("tenant_id", tenantId),
    db.from("tenant_members").select("id, display_name, membership_role, is_active").eq("tenant_id", tenantId).eq("is_active", true).is("deleted_at", null).order("display_name"),
  ]);
  return {
    stores: rows<StoreRow>(s, "stores"),
    access: rows<{ store_id: string; member_id: string; access: string }>(sm, "store members"),
    members: rows<{ id: string; display_name: string; membership_role: string }>(m, "members"),
  };
}

export type BatchStock = {
  batch_id: string; item_id: string; batch_no: string; expiry_date: string | null; status: string; qty_on_hand: number; unit_cost_base: number;
  mrp_base: number | null; sale_price_base: number; expired: boolean; near_expiry: boolean; critical_expiry: boolean;
};
export async function stockInStore(tenantId: string, storeId: string): Promise<BatchStock[]> {
  const lots = await allPages<BatchStock>((a, b) => serviceClient().rpc("stock_by_batch", { p_tenant: tenantId, p_store: storeId }).order("batch_id").range(a, b), "stock");
  return lots.map((b) => ({ ...b, qty_on_hand: Number(b.qty_on_hand), unit_cost_base: Number(b.unit_cost_base), mrp_base: b.mrp_base === null ? null : Number(b.mrp_base), sale_price_base: Number(b.sale_price_base) }));
}

// ── B5b: transfers and counts ────────────────────────────────────────────────
export async function getOpenCount(tenantId: string, storeId: string) {
  const db = serviceClient();
  const { data: k } = await db.from("stock_counts").select("id, count_no, blind, started_at, started_by").eq("tenant_id", tenantId).eq("store_id", storeId).eq("status", "counting").maybeSingle();
  if (!k) return null;
  const ls = await allPages<{ batch_id: string; counted_qty_base: number; system_qty_at_count: number; variance: number; counted_by: string }>((a, b) =>
    db.from("stock_count_lines").select("batch_id, counted_qty_base, system_qty_at_count, variance, counted_by").eq("count_id", (k as { id: string }).id).order("id").range(a, b), "count lines");
  return { ...(k as { id: string; count_no: string; blind: boolean; started_at: string; started_by: string }),
    lines: ls.map((l) => ({ ...l, counted_qty_base: Number(l.counted_qty_base), system_qty_at_count: Number(l.system_qty_at_count), variance: Number(l.variance) })) };
}

// ── B5c: alerts, purchase suggestions, reconciliation ────────────────────────
export type StockAlert = {
  kind: "expired" | "blocked" | "near_expiry" | "critical_stock" | "low_stock"; severity: "critical" | "warning";
  store_id: string; store: string; item_id: string; item: string; batch_no: string | null; expiry_date: string | null; qty: string; level: string | null; days_left: number | null;
};
const ALERT_ORDER = { expired: 0, blocked: 1, critical_stock: 2, near_expiry: 3, low_stock: 4 } as const;
export async function getAlerts(tenantId: string, storeId: string | null = null): Promise<StockAlert[]> {
  const db = serviceClient();
  const raw = await allPages<{ kind: StockAlert["kind"]; severity: StockAlert["severity"]; store_id: string; item_id: string; batch_no: string | null; expiry_date: string | null; qty_base: number; level: number | null; days_left: number | null }>((a, b) =>
    db.rpc("stock_alerts", { p_tenant: tenantId, p_store: storeId }).order("kind").order("store_id").order("item_id").order("batch_id").range(a, b), "alerts");
  if (!raw.length) return [];
  const [items, { stores }] = await Promise.all([listItems(tenantId), listStores(tenantId)]);
  const itemOf = new Map(items.map((i) => [i.id, i]));
  return raw.map((a) => {
    const it = itemOf.get(a.item_id);
    const units = it?.units ?? [];
    return {
      kind: a.kind, severity: a.severity, store_id: a.store_id, store: stores.find((s) => s.id === a.store_id)?.name ?? "", item_id: a.item_id, item: it?.name ?? "",
      batch_no: a.batch_no, expiry_date: a.expiry_date, qty: packText(Number(a.qty_base), units), level: a.level === null ? null : packText(Number(a.level), units), days_left: a.days_left,
    };
  }).sort((x, y) => (x.severity === y.severity ? 0 : x.severity === "critical" ? -1 : 1) || ALERT_ORDER[x.kind] - ALERT_ORDER[y.kind] || x.item.localeCompare(y.item));
}

// Purchase suggestions moved to purchasePlan() in lib/purchasing/data.ts (M-46, D-144).
export async function lastReconciliation(tenantId: string) {
  const { data } = await serviceClient().from("stock_reconciliations").select("ran_at, checked, mismatches").eq("tenant_id", tenantId).order("ran_at", { ascending: false }).limit(1).maybeSingle();
  return data as { ran_at: string; checked: number; mismatches: number } | null;
}
