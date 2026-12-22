-- =============================================================================
-- 0069 PASSWORD RESET LINKS (owner, D-163).
--  The Super Admin makes a one-time link (valid 24 hours) for any clinic staff member who has
--  signed up. The person opens it and chooses a new password; the app then ends their other
--  sign-ins. Email is not set up, so the link is shown once and sent by hand (WhatsApp, SMS).
--  Only the HMAC of the token is stored, as for invites. A new link revokes the older ones.
-- =============================================================================

create table password_resets (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null,
  member_id         uuid not null,
  token_hash        text not null unique,
  expires_at        timestamptz not null default now() + interval '24 hours',
  used_at           timestamptz,
  revoked_at        timestamptz,
  created_by_admin  uuid not null references platform_admins (id),
  created_at        timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, member_id) references tenant_members (tenant_id, id) on delete cascade
);
create index password_resets_member on password_resets (member_id);
comment on table password_resets is 'One-time password reset links made by a platform admin (only the HMAC of the token is stored). Valid 24 hours; a new link revokes the older ones.';

alter table password_resets enable row level security;
revoke all on password_resets from service_role;

-- A new reset link for a staff member who has signed up (older open links stop working).
create or replace function issue_password_reset(p_tenant uuid, p_member uuid, p_token_hash text, p_by_admin uuid)
returns void
language plpgsql security definer
set search_path = pg_catalog, public
as $$
begin
  if not exists (select 1 from platform_admins where id = p_by_admin and is_active) then
    raise exception 'NOT_PLATFORM_ADMIN' using errcode = 'P0001';
  end if;
  if not exists (select 1 from tenant_members where id = p_member and tenant_id = p_tenant and auth_user_id is not null and is_active and deleted_at is null) then
    raise exception 'MEMBER_NOT_RESETTABLE' using errcode = 'P0001';
  end if;
  update password_resets set revoked_at = now() where member_id = p_member and used_at is null and revoked_at is null;
  insert into password_resets (tenant_id, member_id, token_hash, created_by_admin) values (p_tenant, p_member, p_token_hash, p_by_admin);
  insert into audit_log (tenant_id, actor_kind, actor_id, action, target_type, target_id, outcome)
  values (p_tenant, 'platform_admin', p_by_admin, 'member.password_reset_link', 'tenant_member', p_member::text, 'success');
end $$;

-- What a reset link may show and use BEFORE the new password is set.
create or replace function password_reset_preview(p_token_hash text)
returns table (reset_id uuid, tenant_id uuid, tenant_name text, tenant_slug text, member_id uuid, member_name text,
               email text, username text, membership_role text, auth_user_id uuid)
language sql security definer stable
set search_path = pg_catalog, public
as $$
  select r.id, t.id, t.name, t.slug, m.id, m.display_name, m.email, m.username, m.membership_role::text, m.auth_user_id
    from password_resets r join tenant_members m on m.id = r.member_id join tenants t on t.id = r.tenant_id
   where r.token_hash = p_token_hash and r.used_at is null and r.revoked_at is null and r.expires_at > now()
     and m.auth_user_id is not null and m.is_active and m.deleted_at is null and t.status <> 'closed';
$$;

-- Mark the link used, once (after the new password was saved).
create or replace function use_password_reset(p_token_hash text)
returns void
language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare v password_resets;
begin
  select * into v from password_resets
   where token_hash = p_token_hash and used_at is null and revoked_at is null and expires_at > now() for update;
  if v.id is null then raise exception 'RESET_INVALID' using errcode = 'P0001'; end if;
  update password_resets set used_at = now() where id = v.id;
  insert into audit_log (tenant_id, actor_kind, actor_id, action, target_type, target_id, outcome)
  values (v.tenant_id, 'member', v.member_id, 'member.password_reset', 'tenant_member', v.member_id::text, 'success');
end $$;

revoke all on function issue_password_reset(uuid, uuid, text, uuid) from public, anon, authenticated;
revoke all on function password_reset_preview(text)                from public, anon, authenticated;
revoke all on function use_password_reset(text)                    from public, anon, authenticated;
grant execute on function issue_password_reset(uuid, uuid, text, uuid) to service_role;
grant execute on function password_reset_preview(text)                to service_role;
grant execute on function use_password_reset(text)                    to service_role;
