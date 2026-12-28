// 0070 Optical / glass shop stock module (D-164):
//  - Category -> Company -> Glasses/Lens -> Frames/Power as variants via save_optical_product()
//  - Opening stock & purchase invoices without batch/expiry (plus lot merging on repeat purchases)
//  - Opt-in track_expiry (e.g. contact lenses) enforces expiry like medicines
//  - Counter sales, holds, sale returns, void, finance integrity and stock reconciliation all work seamlessly
import { test } from "node:test";
import assert from "node:assert/strict";
import { withTx, expectError, makeTenant, uuid } from "./helpers.mjs";

async function shop(c) {
  const t = await makeTenant(c);
  await c.query(`update tenants set status = 'active' where id = $1`, [t]);
  const { rows: [bp] } = await c.query(`insert into billing_profiles (tenant_id, name, legal_name, is_default) values ($1, 'S', 'Vision Optical', true) returning id`, [t]);
  await c.query(`insert into tenant_settings (tenant_id, default_billing_profile_id, stock_mode) values ($1, $2, 'optical')`, [t, bp.id]);
  const { rows: [st] } = await c.query(`insert into stores (tenant_id, code, name, kind, billing_profile_id, is_sellable, is_dispensing, is_receiving) values ($1, 'SHOP', 'Optical Shop', 'pharmacy', $2, true, true, true) returning id`, [t, bp.id]);
  const aid = uuid();
  await c.query(`insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
                 values ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $2, '', now(), now(), now())`, [aid, `opt-${aid.slice(0, 8)}@example.invalid`]);
  const { rows: [m] } = await c.query(`insert into tenant_members (tenant_id, auth_user_id, membership_role, display_name, email) values ($1, $2, 'tenant_admin', 'Owner', $3) returning id`,
    [t, aid, `opt-${aid.slice(0, 8)}@example.invalid`]);
  const { rows: [{ save_vendor: vendor }] } = await c.query(`select save_vendor($1, null, $2::jsonb, $3)`, [t, JSON.stringify({ name: "Optical Distributors" }), m.id]);
  return { t, store: st.id, admin: m.id, authId: aid, vendor };
}

test("optical stock: create frames & lens power variants, update/swap labels, reject duplicates", async () => {
  await withTx(async (c) => {
    const x = await shop(c);
    await c.query(`set role service_role`);

    // 1. Create Glasses / Frame with 2 frame variants
    const { rows: [{ id: prodId }] } = await c.query(`select save_optical_product($1, null, $2::jsonb, $3) id`, [x.t, JSON.stringify({
      product_kind: "glasses", category: "Sunglasses", company: "Ray-Ban", name: "Aviator RB3025", unit_name: "pcs",
      variants: [
        { variant_label: "Matte Black · 52mm", reorder_level: "2", barcode: "RB3025BLK52", frame_color: "Matte Black", frame_size: "52mm", frame_rim: "full_rim" },
        { variant_label: "Gold · 54mm", reorder_level: "2", frame_color: "Gold", frame_size: "54mm", frame_rim: "full_rim" },
      ],
    }), x.admin]);

    // 2. Duplicate variant label rejected
    await expectError(c, `select save_optical_product($1, null, $2::jsonb, $3)`, [x.t, JSON.stringify({
      product_kind: "lens", category: "Single Vision", company: "Essilor", name: "Blue Cut 1.56",
      variants: [{ variant_label: "-1.00" }, { variant_label: "-1.00" }],
    }), x.admin], /DUPLICATE_VARIANT/);

    // 3. Swap variant labels cleanly in one edit without unique collision, and add a 3rd variant
    const vars = (await c.query(`select item_id, variant_label from optical_variant_details where product_id = $1 order by sort_order`, [prodId])).rows;
    assert.equal(vars.length, 2);
    await c.query(`select save_optical_product($1, $2, $3::jsonb, $4)`, [x.t, prodId, JSON.stringify({
      product_kind: "glasses", category: "Sunglasses", company: "Ray-Ban", name: "Aviator RB3025", unit_name: "pcs",
      variants: [
        { item_id: vars[0].item_id, variant_label: "Gold · 54mm", barcode: "RB3025GLD54" },
        { item_id: vars[1].item_id, variant_label: "Matte Black · 52mm" },
        { variant_label: "Silver · 52mm" },
      ],
    }), x.admin]);

    // 4. resolve_request_context returns stock_mode = 'optical'
    const { rows: [{ ctx }] } = await c.query(`select resolve_request_context($1, $2, $3) ctx`, [x.authId, uuid(), x.t]);
    assert.equal(ctx.stock_mode, "optical");

    await c.query(`reset role`);
    const items = (await c.query(`select item_type, name, track_expiry from inventory_items where tenant_id = $1 order by name`, [x.t])).rows;
    assert.equal(items.length, 3);
    assert.ok(items.every((i) => i.item_type === "optical_frame" && i.track_expiry === false));
    assert.ok(items.some((i) => i.name === "Ray-Ban Aviator RB3025 — Silver · 52mm"));
  });
});

test("optical stock: opening stock, repeat purchases merge NA lots, counter sale, return, and clean books", async () => {
  await withTx(async (c) => {
    const x = await shop(c);
    await c.query(`set role service_role`);

    // Create Lens product with powers (no expiry) + Contact Lens product (track_expiry = true)
    const { rows: [{ id: lensProd }] } = await c.query(`select save_optical_product($1, null, $2::jsonb, $3) id`, [x.t, JSON.stringify({
      product_kind: "lens", category: "Single Vision Lens", company: "Essilor", name: "Crizal 1.56", unit_name: "pair",
      variants: [
        { variant_label: "-1.00", power_sph: "-1.00", lens_index: "1.56", lens_coating: "Blue Cut" },
        { variant_label: "-1.50", power_sph: "-1.50", lens_index: "1.56", lens_coating: "Blue Cut" },
      ],
    }), x.admin]);
    const { rows: [{ id: contactProd }] } = await c.query(`select save_optical_product($1, null, $2::jsonb, $3) id`, [x.t, JSON.stringify({
      product_kind: "lens", category: "Contact Lenses", company: "Bausch & Lomb", name: "SofLens Monthly", unit_name: "box",
      track_expiry: true,
      variants: [{ variant_label: "-2.00" }],
    }), x.admin]);

    const lensVars = (await c.query(`select ov.item_id, u.id unit_id from optical_variant_details ov join item_units u on u.item_id = ov.item_id and u.is_base where ov.product_id = $1 order by ov.sort_order`, [lensProd])).rows;
    const contactVar = (await c.query(`select ov.item_id, u.id unit_id from optical_variant_details ov join item_units u on u.item_id = ov.item_id and u.is_base where ov.product_id = $1`, [contactProd])).rows[0];

    // 1. Opening stock on non-expiry lens works with NO batch & NO expiry
    await c.query(`select post_opening_stock($1, $2, $3, $4::jsonb, 'Opening lens tray', $5, 'A2', null)`, [
      x.t, uuid(), x.store, JSON.stringify([
        { item_id: lensVars[0].item_id, unit_id: lensVars[0].unit_id, qty: 10, unit_cost: 600, mrp: 1200 },
      ]), x.admin,
    ]);

    // 2. Contact lens with track_expiry = true MUST reject missing batch/expiry
    await expectError(c, `select post_opening_stock($1, $2, $3, $4::jsonb, null, $5, 'A2', null)`, [
      x.t, uuid(), x.store, JSON.stringify([
        { item_id: contactVar.item_id, unit_id: contactVar.unit_id, qty: 5, unit_cost: 900, mrp: 1500 },
      ]), x.admin,
    ], /BATCH_REQUIRED|EXPIRY_REQUIRED/);

    // 3. Repeat purchases of optical lens (no batch/expiry) at same cost/MRP merge into ONE lot
    const today = (await c.query(`select stock_today($1)::text d`, [x.t])).rows[0].d;
    await c.query(`select post_purchase_invoice($1, $2, $3, 'OPT-1', $4::date, $5, $6::jsonb, 0, 0, 3000, 0, null, null, $7, 'A2', null)`, [
      x.t, uuid(), x.vendor, today, x.store, JSON.stringify([
        { item_id: lensVars[1].item_id, unit_id: lensVars[1].unit_id, qty: 5, unit_cost: 600, mrp: 1200 },
      ]), x.admin,
    ]);
    await c.query(`select post_purchase_invoice($1, $2, $3, 'OPT-2', $4::date, $5, $6::jsonb, 0, 0, 1800, 0, null, null, $7, 'A2', null)`, [
      x.t, uuid(), x.vendor, today, x.store, JSON.stringify([
        { item_id: lensVars[1].item_id, unit_id: lensVars[1].unit_id, qty: 3, unit_cost: 600, mrp: 1200 },
      ]), x.admin,
    ]);
    const lots = (await c.query(`select ib.id, ib.batch_no, b.qty_on_hand::numeric q from item_batches ib join stock_balances b on b.batch_id = ib.id where ib.item_id = $1`, [lensVars[1].item_id])).rows;
    assert.equal(lots.length, 1);
    assert.equal(lots[0].batch_no, "NA");
    assert.equal(Number(lots[0].q), 8);

    // 4. Hold 1 pair of optical lens, then sell 2 pairs at counter
    const { rows: [{ h }] } = await c.query(`select create_stock_hold($1, $2, $3, null, 'Sita Rai', '9841234567', 24, null, $4::jsonb, $5, 'A1') h`, [
      x.t, uuid(), x.store, JSON.stringify([{ item_id: lensVars[1].item_id, unit_id: lensVars[1].unit_id, qty: 1 }]), x.admin,
    ]);
    assert.ok(h.hold_no);

    const { rows: [{ r: sale }] } = await c.query(`select issue_counter_sale($1, $2, $3, null, 'Sita Rai', '9841234567', $4::jsonb, null, 2400, 0, null, null, $5, 'A1', null, null) r`, [
      x.t, uuid(), x.store, JSON.stringify([
        { kind: "item", item_id: lensVars[1].item_id, unit_id: lensVars[1].unit_id, qty: 2, discount_pct: 0 },
      ]), x.admin,
    ]);
    assert.equal(Number(sale.total), 2400);

    // 5. Return 1 pair back to the shelf (restock = 'sellable')
    const { rows: [alloc] } = await c.query(`select a.id from invoice_line_allocations a join invoice_lines l on l.id = a.invoice_line_id where l.invoice_id = $1`, [sale.invoice_id]);
    await c.query(`select post_sale_return($1, $2, $3, 'refund_cash', null, 'Wrong power', $4::jsonb, $5, 'A2', now(), null)`, [
      x.t, uuid(), sale.invoice_id, JSON.stringify([{ allocation_id: alloc.id, qty_base: 1, restock: "sellable" }]), x.admin,
    ]);
    const { rows: [balAfter] } = await c.query(`select qty_on_hand::numeric q, qty_reserved::numeric r from stock_balances where batch_id = $1`, [lots[0].id]);
    assert.equal(Number(balAfter.q), 7); // 8 - 2 + 1
    assert.equal(Number(balAfter.r), 1); // 1 held

    // 6. Stock & Finance integrity checks pass cleanly
    const { rows: [{ rec }] } = await c.query(`select reconcile_stock_balances($1, $2) rec`, [x.t, x.admin]);
    assert.equal(Number(rec.mismatches), 0);
    const { rows: [{ fin }] } = await c.query(`select verify_finance_integrity($1) fin`, [x.t]);
    assert.equal(fin.mismatches, 0, JSON.stringify(fin.checks));
    await c.query(`reset role`);
  });
});

test("ISOLATION: another clinic cannot update or reference this clinic's optical products", async () => {
  await withTx(async (c) => {
    const a = await shop(c), b = await shop(c);
    await c.query(`set role service_role`);
    const { rows: [{ id: prodA }] } = await c.query(`select save_optical_product($1, null, $2::jsonb, $3) id`, [a.t, JSON.stringify({
      product_kind: "glasses", category: "Frames", company: "Titan", name: "Edge", variants: [{ variant_label: "Black" }],
    }), a.admin]);
    await expectError(c, `select save_optical_product($1, $2, $3::jsonb, $4)`, [b.t, prodA, JSON.stringify({
      product_kind: "glasses", category: "Frames", company: "Titan", name: "Hacked", variants: [{ variant_label: "Gold" }],
    }), b.admin], /PRODUCT_NOT_FOUND/);
    await c.query(`reset role`);
  });
});

test("0071 optical stores: optical -> Optic Store, both -> Pharmacy + Optic Storage, go_live_blockers clean", async () => {
  await withTx(async (c) => {
    const t = await makeTenant(c);
    await c.query(`update tenants set phone = '9841000001' where id = $1`, [t]);
    const { rows: [bp] } = await c.query(`insert into billing_profiles (tenant_id, name, legal_name, is_default) values ($1, 'Main', 'Vision Clinic', true) returning id`, [t]);
    await c.query(`insert into tenant_settings (tenant_id, default_billing_profile_id, stock_mode) values ($1, $2, 'pharmacy')`, [t, bp.id]);
    await c.query(`insert into stores (tenant_id, code, name, kind, billing_profile_id, is_sellable, is_dispensing, is_receiving)
                   values ($1, 'PHARM', 'Pharmacy', 'pharmacy', $2, true, true, true),
                          ($1, 'QUAR', 'Quarantine', 'quarantine', $2, false, false, false)`, [t, bp.id]);

    // 1. Switch to optical-only -> active "Optic Store", unused "Pharmacy" deactivated, go_live_blockers empty
    await c.query(`update tenant_settings set stock_mode = 'optical' where tenant_id = $1`, [t]);
    let active = (await c.query(`select code, name, kind, is_sellable, is_receiving from stores where tenant_id = $1 and is_active order by code`, [t])).rows;
    assert.deepEqual(active.map((s) => [s.code, s.name, s.kind]), [["OPTIC", "Optic Store", "optical"], ["QUAR", "Quarantine", "quarantine"]]);
    assert.equal(active[0].is_sellable, true);
    assert.equal(active[0].is_receiving, true);
    const { rows: [{ b }] } = await c.query(`select go_live_blockers($1) b`, [t]);
    assert.deepEqual(b, []);

    // 2. Switch to both -> active "Pharmacy" + active "Optic Storage" (+ Quarantine)
    await c.query(`update tenant_settings set stock_mode = 'both' where tenant_id = $1`, [t]);
    active = (await c.query(`select code, name, kind from stores where tenant_id = $1 and is_active order by code`, [t])).rows;
    assert.deepEqual(active.map((s) => [s.code, s.name, s.kind]), [
      ["OPTIC", "Optic Storage", "optical"],
      ["PHARM", "Pharmacy", "pharmacy"],
      ["QUAR", "Quarantine", "quarantine"],
    ]);

    // 3. Switch back to pharmacy -> unused Optic Storage deactivated, Pharmacy stays active
    await c.query(`update tenant_settings set stock_mode = 'pharmacy' where tenant_id = $1`, [t]);
    active = (await c.query(`select code, name, kind from stores where tenant_id = $1 and is_active order by code`, [t])).rows;
    assert.deepEqual(active.map((s) => [s.code, s.name, s.kind]), [
      ["PHARM", "Pharmacy", "pharmacy"],
      ["QUAR", "Quarantine", "quarantine"],
    ]);
  });
});

// 0074 (D-166): lenses in the packet's format.
const packet = (variants, extra = {}) => ({
  product_kind: "lens", category: "Single Vision Lens", company: "Hoya", name: "Stellify 155S", model_code: "SL155SV-H",
  lens_design: "single_vision", lens_index: "1.55", diameter_mm: "72", lens_coating: "Anti-reflection", variants, ...extra,
});
const saveLens = (c, x, d, id = null) => c.query(`select save_optical_product($1, $2, $3::jsonb, $4) id`, [x.t, id, JSON.stringify(d), x.admin]).then((r) => r.rows[0].id);

test("lens packet: product values once, SPH / CYL / thickness per power, counted in pcs, blank CYL is 0", async () => {
  await withTx(async (c) => {
    const x = await shop(c);
    await c.query(`set role service_role`);
    const id = await saveLens(c, x, packet([
      { variant_label: "-0.25 / 0.00", power_sph: "-0.25", power_cyl: "", thickness_mm: "1.90" },
      { variant_label: "-1.00 / -1.50", power_sph: "-1", power_cyl: "-1.5", thickness_mm: "1.60" },
    ]));
    const { rows: [p] } = await c.query(`select lens_design, lens_index, diameter_mm::float d, lens_coating, model_code, default_unit_name u from optical_products where id = $1`, [id]);
    assert.deepEqual(p, { lens_design: "single_vision", lens_index: "1.55", d: 72, lens_coating: "Anti-reflection", model_code: "SL155SV-H", u: "pcs" });
    const { rows: v } = await c.query(`select power_sph::float s, power_cyl::float c, thickness_mm::float t from optical_variant_details where product_id = $1 order by sort_order`, [id]);
    assert.deepEqual(v, [{ s: -0.25, c: 0, t: 1.9 }, { s: -1, c: -1.5, t: 1.6 }]);
  });
});

test("lens packet: the same power can't be entered twice under two names; ADD makes it different", async () => {
  await withTx(async (c) => {
    const x = await shop(c);
    await c.query(`set role service_role`);
    const save = `select save_optical_product($1, null, $2::jsonb, $3)`;
    const args = (variants) => [x.t, JSON.stringify(packet(variants)), x.admin];
    await expectError(c, save, args([{ variant_label: "Plano", power_sph: "0" }, { variant_label: "0.00 / 0.00", power_sph: "0.00", power_cyl: "0" }]), /DUPLICATE_POWER/);
    await expectError(c, save, args([{ variant_label: "a", power_sph: "-1", power_add: "9" }]), /check/i);
    await saveLens(c, x, packet([
      { variant_label: "0.00 / 0.00 Add +1.00", power_sph: "0", power_add: "1" }, { variant_label: "0.00 / 0.00 Add +2.00", power_sph: "0", power_add: "2" },
    ], { lens_design: "progressive" }));
  });
});

test("lens packet: 600 powers save and stock inside the 8 s limit, 601 are refused", async () => {
  await withTx(async (c) => {
    const x = await shop(c);
    await c.query(`set role service_role`);
    const many = (n) => Array.from({ length: n }, (_, i) => ({ variant_label: `p${i}`, power_sph: String(-(i % 60) * 0.25), power_cyl: String(-Math.floor(i / 60) * 0.25) }));
    await expectError(c, `select save_optical_product($1, null, $2::jsonb, $3)`, [x.t, JSON.stringify(packet(many(601))), x.admin], /TOO_MANY_VARIANTS/);
    await c.query(`set local statement_timeout = '8s'`);
    let t0 = Date.now();
    const id = await saveLens(c, x, packet(many(600)));
    const saveMs = Date.now() - t0;
    t0 = Date.now();
    const { rows: again } = await c.query(`select item_id, variant_label, power_sph, power_cyl from optical_variant_details where product_id = $1 order by sort_order`, [id]);
    await saveLens(c, x, packet(again), id);
    const editMs = Date.now() - t0;
    const { rows: u } = await c.query(`select ov.item_id, u.id unit_id from optical_variant_details ov join item_units u on u.item_id = ov.item_id where ov.product_id = $1`, [id]);
    t0 = Date.now();
    await c.query(`select post_opening_stock($1, $2, $3, $4::jsonb, null, $5, 'A2', null)`, [x.t, uuid(), x.store, JSON.stringify(u.map((l) => ({ ...l, qty: 2, unit_cost: 300, mrp: 500 }))), x.admin]);
    console.log(`600 powers: save ${saveMs} ms, edit ${editMs} ms, opening stock ${Date.now() - t0} ms`);
    const { rows: [{ q }] } = await c.query(`select sum(qty_on_hand)::int q from stock_balances where tenant_id = $1`, [x.t]);
    assert.equal(q, 1200);
  });
});
