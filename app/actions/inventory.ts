"use server";

import { revalidatePath } from "next/cache";
import { expiryProblem } from "@/lib/inventory/expiry";
import { requireTenant } from "@/lib/auth/context";
import { serviceClient } from "@/lib/supabase/service";
import { inRange, parsePower, powerLabel, rangeText, type Power, type PowerField } from "@/lib/inventory/lens-power";
import { listItems, listOpticalProducts, type ItemRow, type OpticalProductRow } from "@/lib/inventory/data";

// Inventory actions (B5a). Item edits need the Admin area + manage_items; stock postings need
// a password session (stock.post, A2) + manage_stock + 'manage' access to the store, which the
// posting function checks again. The tenant always comes from the session.

type Fail = { ok: false; error: string };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ERRORS: [RegExp, string][] = [
  [/NAME_REQUIRED/, "Enter the item's name."],
  [/ONE_BASE_UNIT/, "Mark exactly one unit as the base (smallest) unit."],
  [/BASE_FACTOR_ONE/, "The base unit's factor must be 1."],
  [/UNIT_NAME_REQUIRED/, "Every unit needs a name."],
  [/DUPLICATE_UNIT/, "Two units have the same name."],
  [/UNIT_IN_USE/, "This item already has stock, so its unit sizes can't change. Add a new unit instead."],
  [/TYPE_LOCKED/, "This item already has stock, so its type can't change."],
  [/BARCODE_TAKEN/, "That barcode is already used by another item."],
  [/SKU_TAKEN/, "That SKU is already used."],
  [/DUPLICATE_POWER/, "The same power is in the list twice. Remove one of them."],
  [/TOO_MANY_VARIANTS/, "A product can hold 600 variants at most. Nothing was saved."],
  [/DUPLICATE_VARIANT/, "Two variants have the same name (frame or power). Make each variant unique."],
  [/VARIANTS_REQUIRED/, "Add at least one variant (frame or power)."],
  [/VARIANT_LABEL_REQUIRED/, "Every variant needs a label (e.g. Black 52mm or -1.50)."],
  [/BAD_PRODUCT_KIND/, "Choose Glasses / Frame, Lens, or Accessory."],
  [/PRODUCT_NOT_FOUND|VARIANT_NOT_FOUND/, "Product not found."],
  [/ITEM_HAS_PURCHASES/, "This has purchase history, so it can't be deleted. Untick In use to stop selling it."],
  [/ITEM_HAS_SALES/, "This has been sold, prescribed or recalled, so it can't be deleted. Untick In use to stop selling it."],
  [/ITEM_BUSY/, "This is on hold for a customer, in an open transfer or in an open stock count. Finish that first, then delete it."],
  [/NO_PERMISSION/, "You don't have permission for this."],
  [/ITEM_NOT_FOUND/, "Item not found."],
  [/PASSWORD_REQUIRED/, "Posting stock needs your password. A PIN session isn't enough."],
  [/NO_STORE_ACCESS/, "You don't manage this store."],
  [/STORE_NOT_RECEIVING/, "This store doesn't receive stock."],
  [/EXPIRY_REQUIRED/, "Medicines need an expiry date."],
  [/BATCH_REQUIRED/, "Enter the batch number."],
  [/BATCH_EXPIRY_MISMATCH/, "That batch number is already on file with a different expiry. Check the label, or give a reason to override."],
  [/PRICE_ABOVE_MRP/, "The sale price can't be above the MRP."],
  [/BAD_QTY/, "Quantities must be more than zero."],
  [/NO_LINES/, "Add at least one line."],
  [/expiry_date > mfg_date|item_batches_check/, "The expiry must be after the manufacturing date."],
  [/batch_no_check/, "Batch numbers use letters, numbers, / . _ - only."],
  [/barcode_check/, "Barcodes are 4–40 letters or numbers."],
  [/inventory_items_name_check/, "The name must be 2 to 120 characters."],
  [/inventory_items_sku_check/, "The SKU is too long (40 characters at most)."],
  [/22P02|invalid input syntax for type numeric/, "A number field has letters in it. Use plain numbers, e.g. 500 or 100."],
  [/check constraint/, "Some values are out of range (e.g. minimum stock above the reorder level)."],
];
function friendly(e: { message?: string; code?: string } | null): string {
  const text = `${e?.code ?? ""} ${e?.message ?? ""}`;
  for (const [re, msg] of ERRORS) if (re.test(text)) return msg + (/line (\d+)/.exec(text) ? ` (line ${/line (\d+)/.exec(text)![1]})` : "");
  console.error("[inventory action]", e?.code, e?.message);
  return "Something went wrong. Nothing was changed.";
}

export type ItemInput = Record<string, unknown> & {
  units: { id?: string; name: string; factor: number | string; is_base?: boolean; can_purchase?: boolean; can_sell?: boolean }[];
  barcodes?: { barcode: string; unit: string }[];
};
export async function saveItem(id: string | null, input: ItemInput): Promise<{ ok: true; id: string } | Fail> {
  const ctx = await requireTenant({ operation: "admin.area", permission: "manage_items", allowPendingTenant: true, next: "/admin/medicines" });
  if (id && !UUID.test(id)) return { ok: false, error: "Item not found." };
  const types = ["medicine", "consumable", "surgical", "lab_reagent", "optical_frame", "optical_lens", "optical_accessory", "other"];
  if (!types.includes(String(input.item_type))) return { ok: false, error: "Choose what kind of item this is." };
  const units = (input.units ?? []).slice(0, 8).map((u) => ({ ...u, name: String(u.name ?? "").trim(), factor: Number(u.factor) }));
  if (units.some((u) => !Number.isFinite(u.factor) || u.factor <= 0)) return { ok: false, error: "Each unit needs a size of more than zero." };
  const name = String(input.name ?? "").trim();
  if (name.length < 2) return { ok: false, error: "Enter the name on the shelf (at least 2 characters)." };
  if (name.length > 120) return { ok: false, error: "The name is too long (120 characters at most)." };
  // Number fields arrive as typed text: accept "1,000" and "500 mg" (the unit picker holds the unit);
  // anything else is refused naming the field, instead of a database error.
  const d: Record<string, unknown> = { ...input, name, units };
  const numeric: [string, string][] = [["strength_value", "Strength"], ["reorder_level", "Reorder at"], ["reorder_qty", "Reorder quantity"], ["min_stock_level", "Critical below"], ["max_stock_level", "Maximum"]];
  const num: Record<string, number | null> = {};
  for (const [key, label] of numeric) {
    const raw = String(d[key] ?? "").trim();
    if (!raw) { d[key] = ""; num[key] = null; continue; }
    const m = /^(\d[\d,]*(?:\.\d+)?)\s*([a-zA-Zµ%]+)?$/.exec(raw);
    const n = m?.[1] ? Number(m[1].replace(/,/g, "")) : NaN;
    if (!Number.isFinite(n)) {
      return { ok: false, error: key === "strength_value"
        ? `Strength must be a number, e.g. 500 (choose mg, ml… next to it). For combinations like "500 mg + 65 mg", leave it empty and use "strength as text".`
        : `${label} must be a number, e.g. 100.` };
    }
    d[key] = String(n); num[key] = n;
  }
  const lo = num.min_stock_level ?? null, ro = num.reorder_level ?? null, hi = num.max_stock_level ?? null, rq = num.reorder_qty ?? null;
  if (rq !== null && rq <= 0) return { ok: false, error: "Reorder quantity must be more than zero." };
  if (hi !== null && hi <= 0) return { ok: false, error: "Maximum must be more than zero." };
  if (lo !== null && ro !== null && lo > ro) return { ok: false, error: "Critical below can't be higher than Reorder at." };
  if (ro !== null && hi !== null && ro > hi) return { ok: false, error: "Reorder at can't be higher than Maximum." };
  const { data, error } = await serviceClient().rpc("save_item", { p_tenant: ctx.tenantId, p_item: id, p_d: d, p_by: ctx.memberId });
  if (error) return { ok: false, error: friendly(error) };
  revalidatePath("/admin/medicines");
  revalidatePath("/admin/stock");
  return { ok: true, id: data as string };
}

/** Delete items that were never bought or sold (D-169). What is on the shelf is taken out of stock and the accounts. */
export async function deleteItems(itemIds: string[]): Promise<{ ok: true } | Fail> {
  const ctx = await requireTenant({ operation: "stock.post", permission: "manage_items", allowPendingTenant: true, next: "/admin/stock" });
  const ids = [...new Set(itemIds ?? [])];
  if (!ids.length || ids.length > 600 || !ids.every((i) => UUID.test(i))) return { ok: false, error: "Item not found." };
  const { error } = await serviceClient().rpc("delete_stock_items", {
    p_tenant: ctx.tenantId, p_items: ids, p_by: ctx.memberId, p_session_level: ctx.level, p_device: ctx.deviceId,
  });
  if (error) return { ok: false, error: friendly(error) };
  revalidatePath("/admin/medicines");
  revalidatePath("/admin/stock");
  revalidatePath("/employee/pharmacy");
  return { ok: true };
}

export async function findItems(q: string, scope: "all" | "pharmacy" | "optical" = "all"): Promise<ItemRow[]> {
  const ctx = await requireTenant({ operation: "admin.area", permission: "view_stock", allowPendingTenant: true, next: "/admin/stock" });
  return (await listItems(ctx.tenantId, String(q ?? "").slice(0, 60)))
    .filter((i) => i.is_active && (scope === "optical" ? Boolean(i.optical) : scope === "pharmacy" ? !i.optical : true))
    .slice(0, 20);
}

export type OpticalVariantInput = {
  item_id?: string | null; /** Frames and accessories; a lens is named by its power. */ variant_label?: string; reorder_level?: string | number | null; min_stock_level?: string | number | null;
  sku?: string | null; barcode?: string | null; is_active?: boolean;
  frame_color?: string | null; frame_size?: string | null; frame_material?: string | null; frame_rim?: string | null;
  power_sph?: string | number | null; power_cyl?: string | number | null; power_add?: string | number | null; thickness_mm?: string | number | null; lens_index?: string | null; lens_coating?: string | null;
};
export type OpticalProductInput = {
  product_kind: "glasses" | "lens" | "accessory";
  category?: string; company?: string; name: string; unit_name?: string;
  track_expiry?: boolean; tax_category?: string; notes?: string; is_active?: boolean;
  lens_design?: string; lens_index?: string; diameter_mm?: string | number; lens_coating?: string; model_code?: string;
  variants: OpticalVariantInput[];
};

export async function saveOpticalProduct(id: string | null, input: OpticalProductInput): Promise<{ ok: true; id: string } | Fail> {
  const ctx = await requireTenant({ operation: "admin.area", permission: "manage_items", allowPendingTenant: true, next: "/admin/medicines" });
  if (id && !UUID.test(id)) return { ok: false, error: "Product not found." };
  if (!["glasses", "lens", "accessory"].includes(input.product_kind)) return { ok: false, error: "Choose Glasses / Frame, Lens, or Accessory." };
  const name = String(input.name ?? "").trim();
  if (name.length < 2) return { ok: false, error: "Enter the product / model name (at least 2 characters)." };
  if (name.length > 100) return { ok: false, error: "Product name is too long (100 characters at most)." };
  const isLens = input.product_kind === "lens";
  const rawVariants = input.variants ?? [];
  if (rawVariants.length > 600) return { ok: false, error: `That is ${rawVariants.length} variants. A product can hold 600 at most, so nothing was saved.` };
  const diameter = String(input.diameter_mm ?? "").trim().replace(/\s*mm$/i, "");
  if (isLens && diameter && !(Number(diameter) >= 5 && Number(diameter) <= 100)) return { ok: false, error: "Diameter must be 5 to 100 mm, e.g. 72." };
  if (!rawVariants.length) return { ok: false, error: "Add at least one variant (frame or power)." };
  const seen = new Set<string>();
  const variants = [];
  for (let i = 0; i < rawVariants.length; i++) {
    const v = rawVariants[i]!;
    let power: Power | null = null;
    if (isLens) {
      const read = (field: PowerField, value: unknown): number | null => { const n = parsePower(String(value ?? "")); return n !== null && inRange(field, n) ? n : null; };
      const blank = (value: unknown) => !String(value ?? "").trim();
      const bad = (field: PowerField): Fail => ({ ok: false, error: `Power ${i + 1}: ${field.toUpperCase()} must be ${rangeText(field)} in 0.25 steps.` });
      const s = read("sph", v.power_sph), cy = blank(v.power_cyl) ? 0 : read("cyl", v.power_cyl), ad = blank(v.power_add) ? null : read("add", v.power_add);
      if (s === null) return bad("sph");
      if (cy === null) return bad("cyl");
      if (ad === null && !blank(v.power_add)) return bad("add");
      power = { sph: s, cyl: cy, add: ad };
    }
    const label = power ? powerLabel(power) : String(v.variant_label ?? "").trim();
    if (!label) return { ok: false, error: `Variant ${i + 1}: enter a frame or power label.` };
    if (label.length > 80) return { ok: false, error: `Variant "${label}": too long (80 characters at most).` };
    if (seen.has(label.toLowerCase())) return { ok: false, error: `Duplicate variant "${label}". Each variant must be unique.` };
    seen.add(label.toLowerCase());
    const parseNum = (val: unknown, fieldLabel: string, min: number, max: number): { ok: true; v: string } | Fail => {
      const s = String(val ?? "").trim();
      if (!s) return { ok: true, v: "" };
      const n = Number(s.replace(/,/g, ""));
      if (!Number.isFinite(n) || n < min || n > max) return { ok: false, error: `Variant "${label}": ${fieldLabel} must be between ${min} and ${max}.` };
      return { ok: true, v: String(n) };
    };
    const ro = parseNum(v.reorder_level, "reorder level", 0, 1_000_000);
    if (!ro.ok) return ro;
    const minL = parseNum(v.min_stock_level, "minimum stock", 0, 1_000_000);
    if (!minL.ok) return minL;
    const thick = parseNum(v.thickness_mm, "thickness", 0.01, 30);
    if (!thick.ok) return thick;
    variants.push({
      item_id: v.item_id && UUID.test(v.item_id) ? v.item_id : null,
      variant_label: label,
      reorder_level: ro.v,
      min_stock_level: minL.v,
      sku: String(v.sku ?? "").trim().slice(0, 40),
      barcode: String(v.barcode ?? "").trim().slice(0, 40),
      is_active: v.is_active !== false,
      frame_color: String(v.frame_color ?? "").trim().slice(0, 40),
      frame_size: String(v.frame_size ?? "").trim().slice(0, 40),
      frame_material: String(v.frame_material ?? "").trim().slice(0, 40),
      frame_rim: ["full_rim", "half_rim", "rimless", "other"].includes(String(v.frame_rim ?? "")) ? String(v.frame_rim) : "",
      power_sph: power ? String(power.sph) : "",
      power_cyl: power ? String(power.cyl) : "",
      power_add: power?.add ? String(power.add) : "",
      thickness_mm: thick.v,
      lens_index: String(v.lens_index ?? "").trim().slice(0, 20),
      lens_coating: String(v.lens_coating ?? "").trim().slice(0, 60),
    });
  }
  const payload = {
    product_kind: input.product_kind,
    category: String(input.category ?? "").trim().slice(0, 60),
    company: String(input.company ?? "").trim().slice(0, 80),
    name,
    unit_name: String(input.unit_name ?? "").trim().slice(0, 20) || "pcs",
    track_expiry: Boolean(input.track_expiry),
    tax_category: input.tax_category === "vat13" ? "vat13" : "exempt",
    notes: String(input.notes ?? "").trim().slice(0, 1000),
    is_active: input.is_active !== false,
    lens_design: ["single_vision", "bifocal", "progressive"].includes(String(input.lens_design)) ? input.lens_design : "",
    lens_index: String(input.lens_index ?? "").trim().slice(0, 20),
    diameter_mm: isLens ? diameter : "",
    lens_coating: String(input.lens_coating ?? "").trim().slice(0, 60),
    model_code: String(input.model_code ?? "").trim().slice(0, 40),
    variants,
  };
  const { data, error } = await serviceClient().rpc("save_optical_product", {
    p_tenant: ctx.tenantId, p_product: id, p_d: payload, p_by: ctx.memberId,
  });
  if (error) return { ok: false, error: friendly(error) };
  revalidatePath("/admin/medicines");
  revalidatePath("/admin/stock");
  revalidatePath("/employee/pharmacy");
  return { ok: true, id: data as string };
}

export async function findOpticalProducts(q: string): Promise<OpticalProductRow[]> {
  const ctx = await requireTenant({ operation: "admin.area", permission: "view_stock", allowPendingTenant: true, next: "/admin/stock" });
  return (await listOpticalProducts(ctx.tenantId, { q: String(q ?? "").slice(0, 60) })).filter((p) => p.is_active).slice(0, 15);
}

export type OpeningLine = {
  item_id: string; unit_id: string; qty: number | string; batch_no?: string; expiry_date?: string; mfg_date?: string;
  unit_cost: number | string; mrp?: number | string; sale_price?: number | string; override_reason?: string;
};
export async function postOpeningStock(input: { idempotencyKey: string; storeId: string; lines: OpeningLine[]; note?: string }):
  Promise<{ ok: true; message: string } | Fail> {
  const ctx = await requireTenant({ operation: "stock.post", permission: "manage_stock", allowPendingTenant: true, next: "/admin/stock" });
  if (!UUID.test(input.idempotencyKey) || !UUID.test(input.storeId)) return { ok: false, error: "Refresh the page and try again." };
  const lines = input.lines ?? [];
  if (lines.length > 600) return { ok: false, error: `That is ${lines.length} lines. Post at most 600 at a time, so no line is lost.` };
  const badDate = expiryProblem(lines);
  if (badDate) return { ok: false, error: badDate };
  const { error } = await serviceClient().rpc("post_opening_stock", {
    p_tenant: ctx.tenantId, p_idempotency_key: input.idempotencyKey, p_store: input.storeId, p_lines: lines, p_note: String(input.note ?? "").slice(0, 300),
    p_by: ctx.memberId, p_session_level: ctx.level, p_device: ctx.deviceId,
  });
  if (error) return { ok: false, error: friendly(error) };
  revalidatePath("/admin/stock");
  revalidatePath("/admin/medicines");
  return { ok: true, message: `Opening stock posted: ${lines.length} line${lines.length === 1 ? "" : "s"}.` };
}

// ── B5b: transfers, adjustments, counts, block/recall, disposal, stores ──────
const MORE_ERRORS: [RegExp, string][] = [
  [/INSUFFICIENT_STOCK|stock_balances_check/, "Not enough stock for that. Stock on hold for customers (Pharmacy → Holds) can't be moved, counted below or disposed of until the hold ends."],
  [/LOT_NOT_SELLABLE/, "That lot is expired or blocked, so it can only go to quarantine."],
  [/TRANSFER_NOT_APPROVED/, "This transfer needs approval before it can be sent."],
  [/TRANSFER_NOT_DISPATCHED/, "This transfer hasn't been sent yet."],
  [/TRANSFER_NOT_OPEN/, "This transfer has already been handled."],
  [/RECEIVE_MUST_MATCH/, "Received plus lost must equal what was sent for every line."],
  [/LOSS_REASON_REQUIRED/, "Give a reason for anything lost in transit."],
  [/NO_PERMISSION/, "You don't have permission for this."],
  [/COUNT_ALREADY_OPEN/, "A count is already open for this store."],
  [/COUNT_NOT_OPEN/, "This count is closed."],
  [/COUNT_OUTDATED/, "Stock moved since this lot was counted. Count it again."],
  [/OTHER_MEMBER_MUST_POST/, "Someone other than the counter must post this count (clinic setting)."],
  [/DISPOSE_FROM_QUARANTINE/, "Stock is disposed from the quarantine store. Move it there first."],
  [/LOT_REQUIRED/, "Choose the lot."],
  [/LOT_NOT_FOUND/, "That lot wasn't found."],
  [/LOT_IN_TRANSFER/, "Some of this lot is on its way between stores. Receive that transfer first, then change the cost."],
  [/BAD_PRICE|numeric field overflow/, "Enter each price as a plain number, e.g. 120 or 12.50."],
  [/BATCH_NOT_FOUND/, "No lot of this medicine has that batch number. Check the label."],
  [/BAD_BATCH_NO/, "Batch numbers use letters, numbers, / . _ - only."],
  [/RECALL_NOT_FOUND/, "That recall wasn't found."],
  [/REASON_REQUIRED/, "Give a reason."],
  [/stores_tenant_id_code_key|stores_code/, "A store with that code already exists."],
];
function friendlier(e: { message?: string; code?: string } | null): string {
  const text = `${e?.code ?? ""} ${e?.message ?? ""}`;
  for (const [re, msg] of MORE_ERRORS) if (re.test(text)) return msg;
  return friendly(e);
}
type R = { ok: true; message?: string } | Fail;
const stockOp = () => requireTenant({ operation: "stock.operate", permission: "view_stock", allowPendingTenant: true, next: "/admin/stock" });
const stockPost = (permission: "manage_stock" | "block_batches" | "dispose_stock" | "set_prices") =>
  requireTenant({ operation: "stock.post", permission, allowPendingTenant: true, next: "/admin/stock" });
const refresh = () => { revalidatePath("/admin/stock"); revalidatePath("/admin/stock/counts"); revalidatePath("/admin/medicines"); };
const rpc = async (fn: string, args: Record<string, unknown>): Promise<{ ok: true; data: unknown } | Fail> => {
  const { data, error } = await serviceClient().rpc(fn, args);
  return error ? { ok: false, error: friendlier(error) } : { ok: true, data };
};

export type TransferItem = { item_id: string; unit_id: string; qty: number | string; batch_id?: string | null };
async function requestTransfer(input: { fromStoreId: string; toStoreId: string; items: TransferItem[]; note?: string }): Promise<R & { id?: string }> {
  const ctx = await stockOp();
  const r = await rpc("request_transfer", { p_tenant: ctx.tenantId, p_by: ctx.memberId, p_from: input.fromStoreId, p_to: input.toStoreId, p_items: (input.items ?? []).slice(0, 100), p_note: String(input.note ?? "").slice(0, 300) });
  if (!r.ok) return r;
  refresh();
  return { ok: true, id: r.data as string, message: "Transfer created." };
}
async function dispatchTransfer(input: { id: string; idempotencyKey: string }): Promise<R> {
  const ctx = await stockOp();
  const r = await rpc("dispatch_transfer", { p_tenant: ctx.tenantId, p_idempotency_key: input.idempotencyKey, p_transfer: input.id, p_by: ctx.memberId, p_session_level: ctx.level, p_device: ctx.deviceId });
  if (!r.ok) return r;
  refresh();
  return { ok: true, message: "Sent." };
}
async function receiveTransfer(input: { id: string; idempotencyKey: string; lines?: { line_id: string; received_base_qty: number; loss_base_qty: number; loss_reason?: string }[] }): Promise<R> {
  const ctx = await stockOp();
  const r = await rpc("receive_transfer", { p_tenant: ctx.tenantId, p_idempotency_key: input.idempotencyKey, p_transfer: input.id, p_lines: input.lines ?? null, p_by: ctx.memberId, p_session_level: ctx.level, p_device: ctx.deviceId });
  if (!r.ok) return r;
  refresh();
  return { ok: true, message: "Received." };
}
// Transfers have no screen of their own (D-149): moving a lot to quarantine is the one use, done in one click.
/** Move a lot into quarantine (request, send and receive). */
export async function moveToQuarantine(input: { fromStoreId: string; batchId: string; itemId: string; unitId: string; qtyBase: number; quarantineId: string }): Promise<R> {
  const created = await requestTransfer({ fromStoreId: input.fromStoreId, toStoreId: input.quarantineId, items: [{ item_id: input.itemId, unit_id: input.unitId, qty: input.qtyBase, batch_id: input.batchId }], note: "Moved to quarantine" });
  if (!created.ok || !created.id) return created;
  const sent = await dispatchTransfer({ id: created.id, idempotencyKey: crypto.randomUUID() });
  if (!sent.ok) return { ok: false, error: `${sent.error} Nothing was moved. Try again.` };
  const got = await receiveTransfer({ id: created.id, idempotencyKey: crypto.randomUUID() });
  if (!got.ok) return { ok: false, error: `Sent, but not yet received in quarantine: ${got.error}` };
  return { ok: true, message: "Moved to quarantine." };
}

export type AdjustLine = { batch_id?: string; qty_base?: number; item_id?: string; unit_id?: string; qty?: number | string; batch_no?: string; expiry_date?: string; unit_cost?: number | string; mrp?: number | string; sale_price?: number | string };
export async function adjustStock(input: { idempotencyKey: string; storeId: string; reason: string; note?: string; lines: AdjustLine[] }): Promise<R> {
  const ctx = await stockPost("manage_stock");
  const badDate = expiryProblem(input.lines ?? []);
  if (badDate) return { ok: false, error: badDate };
  const r = await rpc("post_stock_adjustment", { p_tenant: ctx.tenantId, p_idempotency_key: input.idempotencyKey, p_store: input.storeId, p_reason: input.reason,
    p_note: String(input.note ?? "").slice(0, 300), p_lines: (input.lines ?? []).slice(0, 100), p_by: ctx.memberId, p_session_level: ctx.level, p_device: ctx.deviceId });
  if (!r.ok) return r;
  refresh();
  return { ok: true, message: "Adjustment posted." };
}

/** Correct a lot's prices (D-170), per `unitId`. A price left out stays as it is. Applies in every store. */
export async function editPrices(input: { batchId: string; unitId: string; cost?: string; mrp?: string; sale?: string; reason: string }): Promise<R> {
  const ctx = await stockPost("set_prices");
  if (!UUID.test(input.batchId) || !UUID.test(input.unitId)) return { ok: false, error: "Refresh the page and try again." };
  const price = (v: string | undefined) => (v === undefined ? null : /^\d+(\.\d+)?$|^\.\d+$/.test(String(v).replaceAll(",", "").trim()) ? Number(String(v).replaceAll(",", "")) : NaN);
  const cost = price(input.cost), mrp = price(input.mrp), sale = price(input.sale);
  if ([cost, mrp, sale].some(Number.isNaN)) return { ok: false, error: "Enter each price as a plain number, e.g. 120 or 12.50." };
  const r = await rpc("edit_batch_prices", { p_tenant: ctx.tenantId, p_batch: input.batchId, p_unit: input.unitId, p_cost: cost, p_mrp: mrp, p_sale: sale,
    p_reason: String(input.reason ?? "").slice(0, 250), p_by: ctx.memberId, p_session_level: ctx.level, p_device: ctx.deviceId });
  if (!r.ok) return r;
  refresh();
  return { ok: true, message: r.data ? "Price changed." : "Nothing to change." };
}

export async function setBatchStatus(input: { batchId: string; status: "active" | "blocked" | "recalled"; reason: string }): Promise<R> {
  const ctx = await stockPost("block_batches");
  const r = await rpc("set_batch_status", { p_tenant: ctx.tenantId, p_by: ctx.memberId, p_batch: input.batchId, p_status: input.status, p_reason: String(input.reason ?? "").slice(0, 300), p_session_level: ctx.level });
  if (!r.ok) return r;
  refresh();
  return { ok: true, message: input.status === "active" ? "Unblocked." : input.status === "recalled" ? "Marked recalled in every store." : "Blocked in every store." };
}

export async function startCount(input: { storeId: string; blind: boolean }): Promise<R & { id?: string }> {
  const ctx = await stockOp();
  const r = await rpc("start_stock_count", { p_tenant: ctx.tenantId, p_by: ctx.memberId, p_store: input.storeId, p_blind: input.blind, p_note: null });
  if (!r.ok) return r;
  refresh();
  return { ok: true, id: r.data as string };
}
export async function recordCount(input: { countId: string; batchId: string; countedBase: number; reason?: string }): Promise<R> {
  const ctx = await stockOp();
  const r = await rpc("record_count", { p_tenant: ctx.tenantId, p_by: ctx.memberId, p_count: input.countId, p_batch: input.batchId, p_counted: input.countedBase, p_reason: input.reason ?? null });
  return r.ok ? { ok: true } : r;
}
export async function finishCount(input: { countId: string; action: "post" | "cancel"; idempotencyKey: string }): Promise<R> {
  const ctx = input.action === "post" ? await stockPost("manage_stock") : await stockOp();
  const r = input.action === "post"
    ? await rpc("post_stock_count", { p_tenant: ctx.tenantId, p_idempotency_key: input.idempotencyKey, p_count: input.countId, p_by: ctx.memberId, p_session_level: ctx.level, p_device: ctx.deviceId })
    : await rpc("cancel_stock_count", { p_tenant: ctx.tenantId, p_by: ctx.memberId, p_count: input.countId });
  if (!r.ok) return r;
  refresh();
  return { ok: true, message: input.action === "post" ? "Count posted. Differences are now in stock and the accounts." : "Count cancelled." };
}

export async function disposeStock(input: { idempotencyKey: string; storeId: string; method: string; contractor?: string; witness: string; note?: string; lines: { batch_id: string; qty_base: number }[] }): Promise<R> {
  const ctx = await stockPost("dispose_stock");
  const r = await rpc("post_disposal", { p_tenant: ctx.tenantId, p_idempotency_key: input.idempotencyKey, p_store: input.storeId, p_method: input.method,
    p_contractor: input.contractor ?? null, p_witness: input.witness, p_note: input.note ?? null, p_lines: input.lines, p_by: ctx.memberId, p_session_level: ctx.level, p_device: ctx.deviceId });
  if (!r.ok) return r;
  refresh();
  return { ok: true, message: "Disposal recorded." };
}

export async function runReconciliation(): Promise<{ ok: true; message: string } | Fail> {
  const ctx = await requireTenant({ operation: "stock.post", permission: "manage_stock", allowPendingTenant: true, next: "/admin/stock/reorder" });
  const { data, error } = await serviceClient().rpc("reconcile_stock_balances", { p_tenant: ctx.tenantId, p_by: ctx.memberId });
  if (error) return { ok: false, error: friendly(error) };
  const r = data as { checked: number; mismatches: number };
  revalidatePath("/admin/stock/reorder");
  return { ok: true, message: r.mismatches ? `${r.mismatches} balance(s) differed from the ledger and were repaired (logged for review).` : `All ${r.checked} balances match the stock ledger.` };
}

// ── M-51 bulk recall ─────────────────────────────────────────────────────────
/** Recall one batch number of a medicine in every store (all its lots); staff are notified. */
export async function recallBatch(input: { itemId: string; batchNo: string; reason: string; reference?: string }): Promise<R & { id?: string }> {
  const ctx = await stockPost("block_batches");
  if (!UUID.test(input.itemId ?? "")) return { ok: false, error: "Choose the medicine." };
  const batch = String(input.batchNo ?? "").trim().toUpperCase().slice(0, 30);
  if (!batch) return { ok: false, error: "Enter the batch number." };
  if (String(input.reason ?? "").trim().length < 3) return { ok: false, error: "Give the reason for the recall." };
  const r = await rpc("recall_batch", { p_tenant: ctx.tenantId, p_by: ctx.memberId, p_item: input.itemId, p_batch_no: batch, p_reason: String(input.reason).slice(0, 300),
    p_reference: String(input.reference ?? "").slice(0, 80) || null, p_session_level: ctx.level });
  if (!r.ok) return r;
  refresh(); revalidatePath("/admin/stock/recalls");
  const d = r.data as { recall_id: string; lots: number; bills: number };
  return { ok: true, id: d.recall_id, message: `Recalled: ${d.lots} lot${d.lots === 1 ? "" : "s"}, sold on ${d.bills} bill${d.bills === 1 ? "" : "s"}.` };
}

// ── Pharmacy track step 2 (D-143): per-store stock levels for an item ─────────
/** Set (or clear, when all are blank) one store's min / reorder / max for an item, in base units. */
