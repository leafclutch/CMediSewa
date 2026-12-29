// 0077 Delete a stock item (D-169): only without purchase or sale history; books and stock stay clean.
import { test } from "node:test";
import assert from "node:assert/strict";
import { withTx, expectError, makeTenant, uuid } from "./helpers.mjs";

async function shop(c) {
  const t = await makeTenant(c);
  await c.query(`update tenants set status = 'active' where id = $1`, [t]);
  const { rows: [bp] } = await c.query(`insert into billing_profiles (tenant_id, name, legal_name, is_default) values ($1, 'S', 'Shop', true) returning id`, [t]);
  await c.query(`insert into tenant_settings (tenant_id, default_billing_profile_id, stock_mode) values ($1, $2, 'optical')`, [t, bp.id]);
  const { rows: [st] } = await c.query(`insert into stores (tenant_id, code, name, kind, billing_profile_id, is_sellable, is_dispensing, is_receiving) values ($1, 'SHOP', 'Shop', 'pharmacy', $2, true, true, true) returning id`, [t, bp.id]);
  const aid = uuid(), email = `del-${aid.slice(0, 8)}@example.invalid`;
  await c.query(`insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
                 values ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $2, '', now(), now(), now())`, [aid, email]);
  const { rows: [m] } = await c.query(`insert into tenant_members (tenant_id, auth_user_id, membership_role, display_name, email) values ($1, $2, 'tenant_admin', 'Owner', $3) returning id`, [t, aid, email]);
  const x = { t, store: st.id, admin: m.id };
  x.item = async (name, extra = {}) => {
    const { rows: [{ id }] } = await c.query(`select save_item($1, null, $2::jsonb, $3) id`, [t, JSON.stringify({ item_type: "consumable", name, units: [{ name: "pcs", factor: 1, is_base: true }], ...extra }), m.id]);
    return { item_id: id, unit_id: (await c.query(`select id from item_units where item_id = $1`, [id])).rows[0].id };
  };
  x.open = (it, qty, cost) => c.query(`select post_opening_stock($1, $2, $3, $4::jsonb, null, $5, 'A2', null)`, [t, uuid(), st.id, JSON.stringify([{ ...it, qty, unit_cost: cost }]), m.id]);
  x.args = (...ids) => [t, ids, m.id];
  return x;
}
const DEL = `select delete_stock_items($1, $2::uuid[], $3, 'A2', null) n`;
const balance = async (c, t, code) => Number((await c.query(`select account_balance($1, $2, 'infinity') b`, [t, code])).rows[0].b);

test("delete: opening and found stock are undone, books clean, barcode and SKU free again", async () => {
  await withTx(async (c) => {
    const x = await shop(c);
    const a = await x.item("Gloves", { sku: "G1", barcodes: [{ barcode: "12345678", unit: "pcs" }] });
    await x.open(a, 10, 12.5);
    await c.query(`select post_stock_adjustment($1, $2, $3, 'found', null, $4::jsonb, $5, 'A2', null)`, [x.t, uuid(), x.store, JSON.stringify([{ ...a, qty: 2, unit_cost: 5 }]), x.admin]);
    assert.equal(await balance(c, x.t, "INVENTORY"), 135);
    await c.query(`set role service_role`);
    await expectError(c, `select delete_stock_items($1, $2::uuid[], $3, 'A1', null)`, x.args(a.item_id), /PASSWORD_REQUIRED/);
    assert.equal((await c.query(DEL, x.args(a.item_id))).rows[0].n, 1);
    await expectError(c, DEL, x.args(a.item_id), /ITEM_NOT_FOUND/);
    assert.equal((await c.query(`select reconcile_stock_balances($1, $2) r`, [x.t, x.admin])).rows[0].r.mismatches, 0);
    const fin = (await c.query(`select verify_finance_integrity($1) r`, [x.t])).rows[0].r;
    assert.equal(fin.mismatches, 0, JSON.stringify(fin.checks));
    await x.item("Gloves", { sku: "G1", barcodes: [{ barcode: "12345678", unit: "pcs" }] });
    await c.query(`reset role`);
    for (const acc of ["INVENTORY", "OPENING_EQUITY", "INV_GAIN", "INV_LOSS"]) assert.equal(await balance(c, x.t, acc), 0, acc);
    assert.equal(Number((await c.query(`select sum(qty_on_hand) q from stock_balances where item_id = $1`, [a.item_id])).rows[0].q), 0);
    assert.equal((await c.query(`select count(*)::int n from audit_log where tenant_id = $1 and action = 'item.delete'`, [x.t])).rows[0].n, 1);
  });
});

test("delete: refused with a purchase, a sale or a hold; all or nothing", async () => {
  await withTx(async (c) => {
    const x = await shop(c);
    const bought = await x.item("Bought"), sold = await x.item("Sold"), held = await x.item("Held"), fresh = await x.item("Fresh");
    const { rows: [{ v }] } = await c.query(`select save_vendor($1, null, '{"name":"Vendor One"}'::jsonb, $2) v`, [x.t, x.admin]);
    await c.query(`select post_purchase_invoice($1, $2, $3, 'B-1', stock_today($1), $4, $5::jsonb, 0, 0, 0, 0, null, null, $6, 'A2', null)`, [x.t, uuid(), v, x.store, JSON.stringify([{ ...bought, qty: 5, unit_cost: 10 }]), x.admin]);
    await x.open(sold, 5, 10); await x.open(held, 5, 10);
    await c.query(`select issue_counter_sale($1, $2, $3, null, 'Sita', '9841234567', $4::jsonb, null, 10, 0, null, null, $5, 'A1', null, null)`, [x.t, uuid(), x.store, JSON.stringify([{ kind: "item", ...sold, qty: 1, discount_pct: 0 }]), x.admin]);
    await c.query(`select create_stock_hold($1, $2, $3, null, 'Sita', '9841234567', 24, null, $4::jsonb, $5, 'A1')`, [x.t, uuid(), x.store, JSON.stringify([{ ...held, qty: 1 }]), x.admin]);
    await c.query(`set role service_role`);
    await expectError(c, DEL, x.args(bought.item_id), /ITEM_HAS_PURCHASES/);
    await expectError(c, DEL, x.args(sold.item_id), /ITEM_HAS_SALES/);
    await expectError(c, DEL, x.args(held.item_id), /ITEM_BUSY/);
    await expectError(c, DEL, x.args(fresh.item_id, bought.item_id), /ITEM_HAS_PURCHASES/);
    const { rows: [{ b }] } = await c.query(`select item_delete_blocks($1, $2::uuid[]) b`, [x.t, [bought, sold, held, fresh].map((i) => i.item_id)]);
    assert.deepEqual(b, { [bought.item_id]: "purchases", [sold.item_id]: "sales", [held.item_id]: "busy" });
    await c.query(DEL, x.args(fresh.item_id));
    await c.query(`reset role`);
  });
});

test("delete: a lens power goes on its own and can be added again; the last one takes the product; other clinics can't", async () => {
  await withTx(async (c) => {
    const x = await shop(c), other = await shop(c);
    await c.query(`set role service_role`);
    const save = (id, variants) => c.query(`select save_optical_product($1, $2, $3::jsonb, $4) id`, [x.t, id, JSON.stringify({ product_kind: "lens", category: "Lens", company: "Hoya", name: "Stellify", unit_name: "pcs", variants }), x.admin]).then((r) => r.rows[0].id);
    const power = (s) => ({ variant_label: s, power_sph: s });
    const p = await save(null, [power("-1.00"), power("-1.50")]);
    const vars = async () => (await c.query(`select item_id, variant_label, power_sph from optical_variant_details where product_id = $1 order by sort_order`, [p])).rows;
    const [a, b] = await vars();
    await expectError(c, DEL, [other.t, [a.item_id], other.admin], /ITEM_NOT_FOUND/);
    await c.query(DEL, x.args(a.item_id));
    assert.equal((await vars()).length, 1);
    await save(p, [{ item_id: b.item_id, ...power("-1.50") }, power("-1.00")]);
    await c.query(DEL, x.args(...(await vars()).map((v) => v.item_id)));
    assert.ok((await c.query(`select deleted_at from optical_products where id = $1`, [p])).rows[0].deleted_at);
    await c.query(`reset role`);
  });
});
