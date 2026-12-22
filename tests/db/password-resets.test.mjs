// D-163 password reset links made by the Super Admin: one open link per person, 24 hours,
// one use, only for people who have signed up, and kept away from the app's direct table access.
import { test } from "node:test";
import assert from "node:assert/strict";
import { withTx, expectError, makeTenant, uuid } from "./helpers.mjs";

async function authUser(c) {
  const id = uuid();
  await c.query(
    `insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
     values ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $2, '', now(), now(), now())`,
    [id, `pr-${id.slice(0, 8)}@example.invalid`]);
  return id;
}

test("password reset links: issue, preview, use once, revoke older, refuse the not-signed-up", async () => {
  await withTx(async (c) => {
    const tenant = await makeTenant(c);
    const { rows: [{ id: admin }] } = await c.query(`insert into platform_admins (auth_user_id, display_name) values ($1, 'Op') returning id`, [await authUser(c)]);
    const au = await authUser(c);
    const { rows: [{ id: member }] } = await c.query(
      `insert into tenant_members (tenant_id, auth_user_id, membership_role, display_name, email) values ($1, $2, 'tenant_member', 'Sita', $3) returning id`,
      [tenant, au, `sita-${au.slice(0, 6)}@example.invalid`]);
    const { rows: [{ id: invited }] } = await c.query(
      `insert into tenant_members (tenant_id, membership_role, display_name, email) values ($1, 'tenant_member', 'New', $2) returning id`,
      [tenant, `new-${au.slice(0, 6)}@example.invalid`]);

    await c.query(`select issue_password_reset($1, $2, 'h1', $3)`, [tenant, member, admin]);
    const prev = (h) => c.query(`select * from password_reset_preview($1)`, [h]).then((r) => r.rows);
    assert.equal((await prev("h1"))[0].auth_user_id, au);

    // A second link revokes the first.
    await c.query(`select issue_password_reset($1, $2, 'h2', $3)`, [tenant, member, admin]);
    assert.equal((await prev("h1")).length, 0, "the older link stops working");
    assert.equal((await prev("h2")).length, 1);

    await c.query(`select use_password_reset('h2')`);
    assert.equal((await prev("h2")).length, 0, "a used link is dead");
    await expectError(c, `select use_password_reset('h2')`, [], /RESET_INVALID/);

    // Expired links are dead.
    await c.query(`select issue_password_reset($1, $2, 'h3', $3)`, [tenant, member, admin]);
    await c.query(`update password_resets set expires_at = now() - interval '1 minute' where token_hash = 'h3'`);
    assert.equal((await prev("h3")).length, 0);
    await expectError(c, `select use_password_reset('h3')`, [], /RESET_INVALID/);

    // Not signed up yet (use an invite instead), or not a platform admin.
    await expectError(c, `select issue_password_reset($1, $2, 'h4', $3)`, [tenant, invited, admin], /MEMBER_NOT_RESETTABLE/);
    await expectError(c, `select issue_password_reset($1, $2, 'h5', $3)`, [tenant, member, uuid()], /NOT_PLATFORM_ADMIN|violates foreign key/);

    const { rows: [{ n }] } = await c.query(
      `select count(*)::int n from audit_log where tenant_id = $1 and action in ('member.password_reset_link', 'member.password_reset')`, [tenant]);
    assert.equal(n, 4, "three links and one use are in the audit log");
  });
});

test("password_resets is closed to direct access", async () => {
  await withTx(async (c) => {
    await c.query(`set local role service_role`);
    await expectError(c, `select * from password_resets limit 1`, [], /permission denied/);
    for (const role of ["anon", "authenticated"]) {
      const { rows: [{ ok }] } = await c.query(`select has_function_privilege($1, 'use_password_reset(text)', 'execute') ok`, [role]);
      assert.equal(ok, false, `${role} cannot run use_password_reset`);
    }
  });
});
