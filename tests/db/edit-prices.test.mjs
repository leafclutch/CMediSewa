// 0078 Edit stock prices (D-170): who may, what is revalued, and that the books still match.
import { test } from "node:test";
import assert from "node:assert/strict";
import { withTx, expectError, makeTenant, uuid } from "./helpers.mjs";

async function shop(c) {
  const t = await makeTenant(c);
  await c.query(`update tenants set status = 'active' where id = $1`, [t]);
  const { rows: [bp] } = await c.query(`insert into billing_profiles (tenant_id, name, legal_name, is_default) values ($1, 'S', 'Shop', true) returning id`, [t]);
  await c.query(`insert into tenant_settings (tenant_id, default_billing_profile_id) values ($1, $2)`, [t, bp.id]);
  const { rows: [st] } = await c.query(`insert into stores (tenant_id, code, name, kind, billing_profile_id, is_sellable, is_dispensing, is_receiving) values ($1, 'PHARM', 'Pharmacy', 'pharmacy', $2, true, true, true) returning id`, [t, bp.id]);
  const member = async (role) => {
    const aid = uuid(), email = `pr-${aid.slice(0, 8)}@example.invalid`;
    await c.query(`insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
                   values ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $2, '', now(), now(), now())`, [aid, email]);
    return (await c.query(`insert into tenant_members (tenant_id, auth_user_id, membership_role, display_name, email) values ($1, $2, $3, 'Member', $4) returning id`, [t, aid, role, email])).rows[0].id;
  };
  const admin = await member("tenant_admin"), staff = await member("tenant_member");
  const { rows: [{ id: item }] } = await c.query(`select save_item($1, null, $2::jsonb, $3) id`, [t, JSON.stringify({ item_type: "consumable", name: "Gloves", units: [{ name: "pcs", factor: 1, is_base: true }, { name: "box", factor: 10 }] }), admin]);
  const u = Object.fromEntries((await c.query(`select name, id from item_units where item_id = $1`, [item])).rows.map((r) => [r.name, r.id]));
  const x = { t, store: st.id, admin, staff, item, u };
  x.lot = async () => (await c.query(`select id, unit_cost_base::float cost, mrp_base::float mrp, sale_price_base::float sale from item_batches where item_id = $1`, [item])).rows[0];
  x.args = (lot, o = {}) => [t, lot, o.unit ?? u.pcs, o.cost ?? null, o.mrp ?? null, o.sale ?? null, o.reason ?? "typo", o.by ?? admin, o.level ?? "A2"];
  x.edit = (lot, o) => c.query(EDIT, x.args(lot, o)).then((r) => r.rows[0].ok);
  x.bal = async (code) => Number((await c.query(`select account_balance($1, $2, 'infinity') b`, [t, code])).rows[0].b);
  x.clean = async () => {
    assert.equal((await c.query(`select reconcile_stock_balances($1, $2) r`, [t, admin])).rows[0].r.mismatches, 0);
    const fin = (await c.query(`select verify_finance_integrity($1) r`, [t])).rows[0].r;
    assert.equal(fin.mismatches, 0, JSON.stringify(fin.checks));
  };
  return x;
}
const EDIT = `select edit_batch_prices($1, $2, $3, $4, $5, $6, $7, $8, $9, null) ok`;

test("edit price: opening stock is revalued per unit, held and sold stock is safe, a repeat posts nothing", async () => {
  await withTx(async (c) => {
    const x = await shop(c);
    await c.query(`select post_opening_stock($1, $2, $3, $4::jsonb, null, $5, 'A2', null)`, [x.t, uuid(), x.store, JSON.stringify([{ item_id: x.item, unit_id: x.u.pcs, qty: 20, unit_cost: 5, mrp: 8 }]), x.admin]);
    const line = (qty) => JSON.stringify([{ kind: "item", item_id: x.item, unit_id: x.u.pcs, qty, discount_pct: 0 }]);
    const sell = (qty, paid) => c.query(`select issue_counter_sale($1, $2, $3, null, 'Sita', '9841234567', $4::jsonb, null, $5, 0, null, null, $6, 'A1', null, null)`, [x.t, uuid(), x.store, line(qty), paid, x.admin]);
    await sell(5, 40);
    await c.query(`select create_stock_hold($1, $2, $3, null, 'Sita', '9841234567', 24, null, $4::jsonb, $5, 'A1')`, [x.t, uuid(), x.store, JSON.stringify([{ item_id: x.item, unit_id: x.u.pcs, qty: 3 }]), x.admin]);
    const { id } = await x.lot();
    await c.query(`set role service_role`);
    assert.equal(await x.edit(id, { unit: x.u.box, cost: 60, mrp: 120, sale: 110 }), true);
    assert.equal(await x.edit(id, { unit: x.u.box, cost: 60, mrp: 120, sale: 110 }), false, "a repeat changes nothing");
    await x.clean();
    await c.query(`reset role`);
    assert.deepEqual(await x.lot(), { id, cost: 6, mrp: 12, sale: 11 });
    assert.equal(await x.bal("INVENTORY"), 90, "15 left × 6");
    assert.equal(await x.bal("COGS"), 25, "the past sale keeps its cost");
    assert.equal(await x.bal("INV_GAIN"), 0, "opening stock goes against opening balances, not profit");
    const { rows: [r] } = await c.query(`select received_qty::float r, other_out_qty::float o, closing_qty::float q, closing_value::float v from stock_report($1, null, stock_today($1), stock_today($1))`, [x.t]);
    assert.deepEqual(r, { r: 20, o: 0, q: 15, v: 90 }, "the correction isn't shown as goods moving");
    await sell(2, 22);
    await x.clean();
    assert.equal(await x.bal("COGS"), 37);
    assert.deepEqual((await c.query(`select old_cost::float a, new_cost::float b, old_mrp::float c, new_mrp::float d, reason from batch_price_history where batch_id = $1`, [id])).rows, [{ a: 5, b: 6, c: 8, d: 12, reason: "typo" }]);
  });
});

test("edit price: admin, or a role with set_prices; password, reason, MRP and clinic are checked", async () => {
  await withTx(async (c) => {
    const x = await shop(c), other = await shop(c);
    await c.query(`select post_opening_stock($1, $2, $3, $4::jsonb, null, $5, 'A2', null)`, [x.t, uuid(), x.store, JSON.stringify([{ item_id: x.item, unit_id: x.u.pcs, qty: 5, unit_cost: 5, mrp: 8 }]), x.admin]);
    const { id } = await x.lot();
    assert.equal((await c.query(`select count(*)::int n from role_templates where 'set_prices' = any (permissions)`)).rows[0].n, 0, "no ready-made role carries it");
    const refuse = (o, re) => expectError(c, EDIT, x.args(id, { mrp: 9, ...o }), re);
    await refuse({ by: x.staff }, /NO_PERMISSION/);
    await refuse({ level: "A1" }, /PASSWORD_REQUIRED/);
    await refuse({ reason: " " }, /REASON_REQUIRED/);
    await refuse({ mrp: 7 }, /PRICE_ABOVE_MRP/);
    await refuse({ cost: -1 }, /BAD_PRICE/);
    await expectError(c, EDIT, [other.t, id, x.u.pcs, null, 9, null, "typo", other.admin, "A2"], /LOT_NOT_FOUND/);
    await c.query(`insert into member_permission_overrides (tenant_id, member_id, permission, effect) values ($1, $2, 'set_prices', 'grant')`, [x.t, x.staff]);
    assert.equal(await x.edit(id, { mrp: 9, by: x.staff }), true, "allowed once the admin gives it");
    assert.equal((await x.lot()).sale, 8, "only the MRP was sent");
  });
});

test("edit price: a purchased lot; its bill can be voided only once the cost is back", async () => {
  await withTx(async (c) => {
    const x = await shop(c);
    const { rows: [{ v }] } = await c.query(`select save_vendor($1, null, '{"name":"Vendor One"}'::jsonb, $2) v`, [x.t, x.admin]);
    const { rows: [{ id: bill }] } = await c.query(`select post_purchase_invoice($1, $2, $3, 'B-1', stock_today($1), $4, $5::jsonb, 0, 0, 0, 0, null, null, $6, 'A2', null) id`, [x.t, uuid(), v, x.store, JSON.stringify([{ item_id: x.item, unit_id: x.u.pcs, qty: 10, unit_cost: 50, mrp: 80 }]), x.admin]);
    const { id } = await x.lot();
    await x.edit(id, { cost: 5 });
    await x.clean();
    assert.deepEqual([await x.bal("INVENTORY"), await x.bal("INV_LOSS"), await x.bal("AP_VENDORS")], [50, 450, -500], "the vendor's bill is unchanged");
    const VOID = `select void_purchase_invoice($1, $2, $3, 'wrong', $4, 'A2', now(), null)`;
    await expectError(c, VOID, [x.t, uuid(), bill, x.admin], /COST_CORRECTED/);
    await x.edit(id, { cost: 50 });
    await c.query(VOID, [x.t, uuid(), bill, x.admin]);
    await x.clean();
    assert.equal(await x.bal("INVENTORY"), 0);
    assert.equal(await x.bal("INV_GAIN") + await x.bal("INV_LOSS"), 0);
  });
});
