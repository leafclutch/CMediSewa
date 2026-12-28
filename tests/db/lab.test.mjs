// 0075 Lab billing (D-167): own tests and rates, referrers, one bill per case. As service_role, like the app.
import { test } from "node:test";
import assert from "node:assert/strict";
import { withTx, expectError, makeTenant, uuid } from "./helpers.mjs";

async function member(c, t, keys) {
  const id = uuid(), mail = `lab-${id.slice(0, 8)}@example.invalid`;
  await c.query(`insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
                 values ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $2, '', now(), now(), now())`, [id, mail]);
  const { rows: [m] } = await c.query(`insert into tenant_members (tenant_id, auth_user_id, membership_role, display_name, email) values ($1, $2, 'tenant_member', 'Staff', $3) returning id`, [t, id, mail]);
  const { rows: [r] } = await c.query(`insert into tenant_roles (tenant_id, name, permissions) values ($1, $2, $3) returning id`, [t, `R-${uuid().slice(0, 6)}`, keys]);
  await c.query(`insert into member_roles (tenant_id, member_id, role_id) values ($1, $2, $3)`, [t, m.id, r.id]);
  return m.id;
}
async function setup(c, { credit = true } = {}) {
  const t = await makeTenant(c);
  await c.query(`update tenants set status = 'active' where id = $1`, [t]);
  const { rows: [bp] } = await c.query(`insert into billing_profiles (tenant_id, name, legal_name, is_default) values ($1, 'C', 'C Ltd', true) returning id`, [t]);
  await c.query(`insert into tenant_settings (tenant_id, default_billing_profile_id, allow_credit, credit_limit_per_patient) values ($1, $2, $3, 1000)`, [t, bp.id, credit]);
  const by = await member(c, t, ["manage_lab_orders", "view_lab"]), viewer = await member(c, t, ["view_lab", "pharmacy_sell"]);
  const tests = [];
  for (const [n, p] of [["CBC", 100], ["TSH", 100], ["LFT", 100]]) tests.push((await c.query(`insert into lab_tests (tenant_id, name, price_npr) values ($1, $2, $3) returning id`, [t, n, p])).rows[0].id);
  const { rows: [ref] } = await c.query(`insert into lab_referrers (tenant_id, name, phone) values ($1, 'Dr. A', '9800000001') returning id`, [t]);
  await c.query(`set role service_role`);
  return { t, by, viewer, tests, ref: ref.id };
}
const NEW = { title: "Mrs.", full_name: "Gita Lama", sex: "female", age_years: 35, phone: "9811111111" };
const BILL = `select issue_lab_bill($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'A1', null) r`;
const args = (x, o = {}) => [x.t, o.key ?? uuid(), o.patient ?? null, JSON.stringify(o.details ?? (o.patient ? {} : NEW)), JSON.stringify(o.case ?? { referrer_id: x.ref }), o.tests ?? x.tests,
  o.discount ?? 0, o.cash ?? 0, o.online ?? 0, o.channel ?? null, o.by ?? x.by];
const bill = async (c, x, o) => (await c.query(BILL, args(x, o))).rows[0].r;
const asAdmin = async (c, sql, p) => { await c.query(`reset role`); const r = (await c.query(sql, p)).rows; await c.query(`set role service_role`); return r; };

test("a lab bill registers the patient, bills at the lab's rates, shares the discount and balances", async () => {
  await withTx(async (c) => {
    const x = await setup(c);
    const r = await bill(c, x, { discount: 10, cash: 200 });
    assert.deepEqual([Number(r.total), Number(r.due), Number(r.lab_no)], [290, 90, 1]);
    const [inv] = await asAdmin(c, `select i.source, i.title, i.store_id, p.full_name, p.title pt, o.referrer_name, o.centre_name, o.day_no from invoices i join patients p on p.id = i.patient_id join lab_orders o on o.invoice_id = i.id where i.id = $1`, [r.invoice_id]);
    assert.deepEqual(inv, { source: "lab", title: "Lab", store_id: null, full_name: "Gita Lama", pt: "Mrs.", referrer_name: "Dr. A", centre_name: "Main", day_no: 1 });
    const lines = await asAdmin(c, `select description d, discount_amount::float x, line_total::float t from invoice_lines where invoice_id = $1 order by line_no`, [r.invoice_id]);
    assert.deepEqual(lines.map((l) => l.d), ["CBC", "TSH", "LFT"]);
    assert.equal(Math.round(lines.reduce((s, l) => s + l.x, 0) * 100), 1000, "line discounts add up to the bill's discount");
    const led = Object.fromEntries((await asAdmin(c, `select account_code a, sum(debit - credit)::float n from ledger_entries where tenant_id = $1 group by 1`, [x.t])).map((e) => [e.a, e.n]));
    assert.deepEqual(led, { AR_PATIENTS: 90, CASH: 200, REV_SERVICES: -290 });
  });
});

test("a retry bills once; numbers run on; a known patient is not registered twice or overwritten", async () => {
  await withTx(async (c) => {
    const x = await setup(c), key = uuid();
    const a = await bill(c, x, { key, cash: 300 }), again = await bill(c, x, { key, cash: 300 });
    assert.equal(again.invoice_id, a.invoice_id); assert.equal(again.replayed, true);
    const [p] = await asAdmin(c, `select patient_id id from invoices where id = $1`, [a.invoice_id]);
    const b = await bill(c, x, { patient: p.id, details: { phone: "9899999999", address: "Patan" }, case: {}, tests: [x.tests[0]], online: 100, channel: "esewa" });
    assert.equal(Number(b.lab_no), 2);
    const [q] = await asAdmin(c, `select count(*)::int n, max(phone) phone, max(address) address from patients where tenant_id = $1`, [x.t]);
    assert.deepEqual(q, { n: 1, phone: "9811111111", address: "Patan" });
    const [o] = await asAdmin(c, `select referrer_name from lab_orders where invoice_id = $1`, [b.invoice_id]);
    assert.equal(o.referrer_name, "Self");
  });
});

test("refusals: permission, tests, discount, payment, dues, another clinic's records", async () => {
  await withTx(async (c) => {
    const x = await setup(c), no = (o, re) => expectError(c, BILL, args(x, o), re);
    await no({ by: x.viewer, cash: 300 }, /NO_PERMISSION/);
    await no({ tests: [] }, /NO_TESTS/);
    await no({ tests: [x.tests[0], x.tests[0]] }, /TEST_TWICE/);
    await no({ discount: 301 }, /BAD_DISCOUNT/);
    await no({ discount: 100, cash: 200 }, /DISCOUNT_NEEDS_APPROVAL/);
    await no({ cash: 301 }, /OVERPAYMENT/);
    await no({ online: 300 }, /CHANNEL_REQUIRED/);
    await no({ cash: 300, case: { centre_id: uuid() } }, /PLACE_NOT_FOUND/);
    await c.query(`update lab_tests set is_active = false where id = $1`, [x.tests[2]]);
    await no({ cash: 300 }, /TEST_NOT_FOUND/);
    await c.query(`reset role`);
    const y = await setup(c, { credit: false });
    await expectError(c, BILL, args(y, { cash: 100 }), /PAYMENT_REQUIRED/);
    await expectError(c, BILL, args(y, { cash: 300, case: { referrer_id: x.ref } }), /REFERRER_NOT_FOUND/);
    await expectError(c, BILL, args(y, { cash: 100, tests: [x.tests[0]] }), /TEST_NOT_FOUND/);
  });
});

test("one of the clinic's own doctors can be the referrer, only while active and only in that clinic", async () => {
  await withTx(async (c) => {
    const x = await setup(c);
    await c.query(`reset role`);
    const doc = await member(c, x.t, []);
    await c.query(`update tenant_members set display_name = 'Dr. Own' where id = $1`, [doc]);
    await c.query(`insert into doctor_profiles (tenant_id, member_id) values ($1, $2)`, [x.t, doc]);
    await c.query(`set role service_role`);
    const mine = { referrer_member_id: doc };
    const r = await bill(c, x, { cash: 300, case: mine });
    const [o] = await asAdmin(c, `select referrer_id, referrer_member_id m, referrer_name n from lab_orders where invoice_id = $1`, [r.invoice_id]);
    assert.deepEqual(o, { referrer_id: null, m: doc, n: "Dr. Own" });
    await expectError(c, BILL, args(x, { cash: 300, case: { ...mine, referrer_id: x.ref } }), /REFERRER_NOT_FOUND/);
    await expectError(c, BILL, args(x, { cash: 300, case: { referrer_member_id: x.by } }), /REFERRER_NOT_FOUND/);
    await asAdmin(c, `update tenant_members set is_active = false where id = $1`, [doc]);
    await expectError(c, BILL, args(x, { cash: 300, case: mine }), /REFERRER_NOT_FOUND/);
    await asAdmin(c, `update tenant_members set is_active = true where id = $1`, [doc]);
    await c.query(`reset role`);
    const y = await setup(c);
    await expectError(c, BILL, args(y, { cash: 300, case: mine }), /REFERRER_NOT_FOUND/);
  });
});

test("lab staff collect the balance; a bill voided the same day refunds it", async () => {
  await withTx(async (c) => {
    const x = await setup(c), r = await bill(c, x, { cash: 100 });
    const [p] = await asAdmin(c, `select patient_id id from invoices where id = $1`, [r.invoice_id]);
    await c.query(`select collect_patient_dues($1, $2, $3, 200, 0, null, null, $4, 'A1', null)`, [x.t, uuid(), p.id, x.by]);
    await c.query(`reset role`);
    const boss = await member(c, x.t, ["void_invoices"]);
    await c.query(`set role service_role`);
    await c.query(`select void_invoice($1, $2, $3, 'wrong patient', $4, 'A2', now(), null)`, [x.t, uuid(), r.invoice_id, boss]);
    const led = await asAdmin(c, `select account_code a, sum(debit - credit)::float n from ledger_entries where tenant_id = $1 group by 1 having sum(debit - credit) <> 0`, [x.t]);
    assert.deepEqual(led, []);
  });
});
