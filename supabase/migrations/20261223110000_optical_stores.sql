-- =============================================================================
-- 0071 OPTIC STORE & OPTIC STORAGE COUNTERS (owner, D-165).
--  - For an optical-only shop (stock_mode = 'optical'): one selling/receiving
--    counter store named "Optic Store" (kind = 'optical', code = 'OPTIC'); an
--    unused default "Pharmacy" store is deactivated so only Optic Store +
--    Quarantine appear.
--  - For a clinic with both (stock_mode = 'both'): two selling/receiving counter
--    stores — "Pharmacy" (kind = 'pharmacy') and "Optic Storage" (kind = 'optical').
--  - For pharmacy-only (stock_mode = 'pharmacy'): "Pharmacy" active; an unused
--    optical store is deactivated.
--  - go_live_blockers() accepts an active pharmacy OR optical store.
--  - Trigger on tenant_settings (AFTER UPDATE OF stock_mode) keeps stores in sync
--    automatically whenever a clinic is created as optical/both or switches mode.
-- =============================================================================

alter table stores drop constraint stores_kind_check;
alter table stores add constraint stores_kind_check
  check (kind in ('main', 'pharmacy', 'optical', 'emergency', 'department', 'branch', 'quarantine'));

-- Allow optical-only shops to go live with an active Optic Store (no Pharmacy store required).
create or replace function public.go_live_blockers(p_tenant uuid)
 returns text[]
 language plpgsql
 stable
 set search_path to 'pg_catalog', 'public'
as $function$
declare v_mods text[] := effective_modules(p_tenant); v_out text[] := '{}'; v_t tenants;
begin
  select * into v_t from tenants where id = p_tenant;
  if coalesce(btrim(v_t.phone), '') = '' then v_out := array_append(v_out, 'clinic_phone'); end if;
  if not exists (select 1 from billing_profiles where tenant_id = p_tenant and is_default and is_active and coalesce(btrim(legal_name), '') <> '') then
    v_out := array_append(v_out, 'billing_profile');
  end if;
  if 'pharmacy_counter' = any (v_mods)
     and not exists (select 1 from stores where tenant_id = p_tenant and kind in ('pharmacy', 'optical') and is_active) then
    v_out := array_append(v_out, 'pharmacy_store');
  end if;
  return v_out;
end $function$;

-- Internal helper: true when a store has no stock, sales, purchases, holds, openings or counts.
create or replace function store_is_unused(p_tenant uuid, p_store uuid)
returns boolean
language sql stable
set search_path = pg_catalog, public
as $$
  select not exists (select 1 from stock_movements where tenant_id = p_tenant and store_id = p_store)
     and not exists (select 1 from invoices where tenant_id = p_tenant and store_id = p_store)
     and not exists (select 1 from purchase_invoices where tenant_id = p_tenant and received_store_id = p_store)
     and not exists (select 1 from stock_openings where tenant_id = p_tenant and store_id = p_store)
     and not exists (select 1 from stock_counts where tenant_id = p_tenant and store_id = p_store)
     and not exists (select 1 from stock_holds where tenant_id = p_tenant and store_id = p_store);
$$;
revoke all on function store_is_unused(uuid, uuid) from public, anon, authenticated, service_role;

-- Sync a tenant's selling/storage counters with tenant_settings.stock_mode:
--   'optical'  -> active "Optic Store" (kind = 'optical'); unused pharmacy store deactivated
--   'both'     -> active "Pharmacy" (kind = 'pharmacy') + active "Optic Storage" (kind = 'optical')
--   'pharmacy' -> active "Pharmacy" (kind = 'pharmacy'); unused optical store deactivated
-- Never deletes any store or touches stores that already hold history.
create or replace function sync_stock_mode_stores(p_tenant uuid)
returns void
language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare
  v_mode text;
  v_bp uuid;
  v_opt uuid;
  v_pharm uuid;
  v_opt_name text;
begin
  select stock_mode, default_billing_profile_id into v_mode, v_bp
    from tenant_settings where tenant_id = p_tenant;
  if v_mode is null then return; end if;
  if v_bp is null then
    select id into v_bp from billing_profiles where tenant_id = p_tenant and is_active order by is_default desc limit 1;
  end if;

  select id into v_opt from stores where tenant_id = p_tenant and kind = 'optical' order by created_at limit 1;
  select id into v_pharm from stores where tenant_id = p_tenant and kind = 'pharmacy' order by created_at limit 1;

  if v_mode in ('optical', 'both') then
    v_opt_name := case when v_mode = 'optical' then 'Optic Store' else 'Optic Storage' end;
    if v_opt is null then
      insert into stores (tenant_id, code, name, kind, billing_profile_id, is_sellable, is_dispensing, is_receiving, is_active)
      values (p_tenant, 'OPTIC', v_opt_name, 'optical', v_bp, true, true, true, true)
      on conflict (tenant_id, code) do update
        set name = excluded.name, kind = 'optical', is_sellable = true, is_dispensing = true, is_receiving = true, is_active = true
      returning id into v_opt;
    else
      update stores set name = v_opt_name, is_sellable = true, is_dispensing = true, is_receiving = true, is_active = true
       where id = v_opt;
    end if;
  elsif v_opt is not null and store_is_unused(p_tenant, v_opt) then
    update stores set is_active = false where id = v_opt;
  end if;

  if v_mode in ('pharmacy', 'both') then
    if v_pharm is null then
      insert into stores (tenant_id, code, name, kind, billing_profile_id, is_sellable, is_dispensing, is_receiving, is_active)
      values (p_tenant, 'PHARM', 'Pharmacy', 'pharmacy', v_bp, true, true, true, true)
      on conflict (tenant_id, code) do update
        set is_sellable = true, is_dispensing = true, is_receiving = true, is_active = true;
    else
      update stores set is_active = true where id = v_pharm;
    end if;
  elsif v_pharm is not null and store_is_unused(p_tenant, v_pharm) then
    update stores set is_active = false where id = v_pharm;
  end if;
end $$;

revoke all on function sync_stock_mode_stores(uuid) from public, anon, authenticated;
grant execute on function sync_stock_mode_stores(uuid) to service_role;

-- Keep stores automatically synced whenever stock_mode changes on tenant_settings.
create or replace function tenant_settings_sync_stores()
returns trigger
language plpgsql security definer
set search_path = pg_catalog, public
as $$
begin
  perform sync_stock_mode_stores(new.tenant_id);
  return new;
end $$;
revoke all on function tenant_settings_sync_stores() from public, anon, authenticated, service_role;

drop trigger if exists tenant_settings_sync_stores on tenant_settings;
create trigger tenant_settings_sync_stores
  after update of stock_mode on tenant_settings
  for each row
  when (old.stock_mode is distinct from new.stock_mode)
  execute function tenant_settings_sync_stores();
