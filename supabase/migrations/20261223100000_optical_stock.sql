-- =============================================================================
-- 0070 OPTICAL / GLASS SHOP STOCK MODULE (owner, D-164).
--  Expands CMediSewa's stock module for optical / glass shops using the
--  Category -> Company -> Glasses/Lens -> Frames/Power (variants) format while
--  keeping all sales, billing, purchasing, stock ledger, holds, returns, finance
--  journal, and reports completely unified.
--
--  1. tenant_settings.stock_mode ('pharmacy' | 'optical' | 'both', default 'pharmacy')
--     returned by resolve_request_context() so existing clinics stay unchanged.
--  2. inventory_items gains optical item types ('optical_frame', 'optical_lens',
--     'optical_accessory') and track_expiry (opt-in for contact lenses / solutions).
--  3. optical_products (Category, Company, Glasses/Lens, Model) +
--     optical_variant_details (1:1 with inventory_items for each Frame / Power).
--  4. save_optical_product(): atomic create/update of a product and all variants.
--  5. Batch/expiry checks respect track_expiry; repeat purchases of non-batch
--     ('NA', no expiry) items from the same vendor at the same cost/MRP/sale
--     price merge into one lot (extending D-152).
-- =============================================================================

-- ── 1. tenant_settings.stock_mode ─────────────────────────────────────────────
alter table tenant_settings
  add column if not exists stock_mode text not null default 'pharmacy'
  check (stock_mode in ('pharmacy', 'optical', 'both'));
comment on column tenant_settings.stock_mode is
  'Which stock catalogue/counter mode this tenant uses: pharmacy (default), optical (glass shop), or both.';

-- Update resolve_request_context to include stock_mode (same signature & grants).
create or replace function resolve_request_context(p_auth_user uuid, p_session uuid, p_tenant uuid default null)
returns jsonb
language plpgsql stable
set search_path = pg_catalog, public
as $$
declare
  v_member tenant_members; v_tenant tenants; v_count int; v_sa session_assurance; v_roles jsonb; v_profs text[];
begin
  select count(*) into v_count
    from tenant_members tm join tenants t on t.id = tm.tenant_id
   where tm.auth_user_id = p_auth_user and tm.is_active and tm.deleted_at is null and t.status <> 'closed'
     and (p_tenant is null or tm.tenant_id = p_tenant);
  if v_count = 0 then return null; end if;
  select tm.* into v_member
    from tenant_members tm join tenants t on t.id = tm.tenant_id
   where tm.auth_user_id = p_auth_user and tm.is_active and tm.deleted_at is null and t.status <> 'closed'
     and (p_tenant is null or tm.tenant_id = p_tenant)
   order by tm.last_active_at desc nulls last, tm.created_at
   limit 1;
  select * into v_tenant from tenants where id = v_member.tenant_id;
  select * into v_sa from session_assurance
   where session_id = p_session and auth_user_id = p_auth_user and expires_at > now();
  select coalesce(jsonb_agg(jsonb_build_object('name', r.name, 'home_route', r.home_route, 'template_key', r.template_key) order by r.created_at), '[]')
    into v_roles
    from member_roles mr join tenant_roles r on r.id = mr.role_id
   where mr.member_id = v_member.id and r.is_active;
  select coalesce(array_agg(distinct profession), '{}') into v_profs
    from member_credentials where member_id = v_member.id and verified_at is not null
     and (expires_on is null or expires_on >= current_date);
  return jsonb_build_object(
    'member_id', v_member.id,
    'tenant_id', v_tenant.id,
    'tenant_slug', v_tenant.slug,
    'tenant_name', v_tenant.name,
    'tenant_status', v_tenant.status,
    'business_type', v_tenant.business_type,
    'membership_role', v_member.membership_role,
    'display_name', v_member.display_name,
    'memberships', v_count,
    'roles', v_roles,
    'professions', to_jsonb(v_profs),
    'permissions', to_jsonb(effective_permissions(v_member.id)),
    'modules', to_jsonb(effective_modules(v_tenant.id)),
    'assurance', case when v_sa.session_id is null then null else jsonb_build_object(
      'level', v_sa.level, 'method', v_sa.method, 'device_id', v_sa.device_id,
      'password_auth_at', v_sa.password_auth_at, 'reauth_at', v_sa.reauth_at, 'tenant_id', v_sa.tenant_id) end,
    'pin_policy', (select pin_policy from tenant_settings where tenant_id = v_tenant.id),
    'shift_window_hours', (select shift_window_hours from tenant_settings where tenant_id = v_tenant.id),
    'idle_lock_minutes', (select idle_lock_minutes from tenant_settings where tenant_id = v_tenant.id),
    'stock_mode', (select stock_mode from tenant_settings where tenant_id = v_tenant.id)
  );
end $$;

-- ── 2. inventory_items: optical types + optional expiry tracking ──────────────
alter table inventory_items drop constraint inventory_items_item_type_check;
alter table inventory_items add constraint inventory_items_item_type_check
  check (item_type in ('medicine', 'consumable', 'surgical', 'lab_reagent', 'optical_frame', 'optical_lens', 'optical_accessory', 'other'));

alter table inventory_items add column if not exists track_expiry boolean not null default false;
comment on column inventory_items.track_expiry is
  'When true on a non-medicine item (e.g. contact lenses or lens solutions), batch & expiry are required like medicines.';

-- ── 3. optical_products & optical_variant_details ─────────────────────────────
create table optical_products (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references tenants (id) on delete restrict,
  product_kind       text not null check (product_kind in ('glasses', 'lens', 'accessory')),
  category_id        uuid,
  manufacturer_id    uuid,
  name               text not null check (length(btrim(name)) between 2 and 100),
  default_unit_name  text not null default 'pcs' check (length(btrim(default_unit_name)) between 1 and 20),
  track_expiry       boolean not null default false,
  tax_category       text not null default 'exempt' check (tax_category in ('exempt', 'vat13')),
  notes              text check (length(notes) <= 1000),
  is_active          boolean not null default true,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  deleted_at         timestamptz,
  unique (tenant_id, id),
  foreign key (tenant_id, category_id) references item_categories (tenant_id, id),
  foreign key (tenant_id, manufacturer_id) references manufacturers (tenant_id, id)
);
create index optical_products_lookup on optical_products (tenant_id, product_kind, lower(name));
create trigger optical_products_touch before update on optical_products for each row execute function touch_updated_at();
comment on table optical_products is
  'Parent optical product group (Category -> Company -> Glasses/Lens -> Model). Each Frame or Power variant is a real inventory_items row linked via optical_variant_details.';

create table optical_variant_details (
  item_id         uuid primary key,
  tenant_id       uuid not null,
  product_id      uuid not null,
  variant_label   text not null check (length(btrim(variant_label)) between 1 and 80),
  sort_order      integer not null default 0,
  -- Optional frame specs (glasses)
  frame_color     text check (length(frame_color) <= 40),
  frame_size      text check (length(frame_size) <= 40),
  frame_material  text check (length(frame_material) <= 40),
  frame_rim       text check (frame_rim in ('full_rim', 'half_rim', 'rimless', 'other')),
  -- Optional lens specs (lens)
  power_sph       numeric(5,2) check (power_sph between -30 and 30),
  power_cyl       numeric(5,2) check (power_cyl between -15 and 15),
  lens_index      text check (length(lens_index) <= 20),
  lens_coating    text check (length(lens_coating) <= 60),
  unique (tenant_id, item_id),
  foreign key (tenant_id, item_id) references inventory_items (tenant_id, id) on delete cascade,
  foreign key (tenant_id, product_id) references optical_products (tenant_id, id) on delete cascade
);
create unique index optical_variant_unique on optical_variant_details (tenant_id, product_id, lower(btrim(variant_label)));
create index optical_variant_product on optical_variant_details (tenant_id, product_id, sort_order);
comment on table optical_variant_details is
  '1:1 variant metadata for an inventory_items row belonging to an optical_products parent (Frames for glasses, Power for lenses).';

alter table optical_products enable row level security;
alter table optical_variant_details enable row level security;
-- Written only through save_optical_product (atomic, audited). App reads.
revoke insert, update, delete on optical_products, optical_variant_details from service_role;

-- ── 4. save_optical_product: atomic product + variants write ──────────────────
-- p_d: { product_kind: 'glasses'|'lens'|'accessory', category, company, name, unit_name,
--        track_expiry, tax_category, notes, is_active,
--        variants: [{ item_id?, variant_label, reorder_level?, min_stock_level?, sku?, barcode?,
--                     is_active?, frame_color?, frame_size?, frame_material?, frame_rim?,
--                     power_sph?, power_cyl?, lens_index?, lens_coating? }] }
create or replace function save_optical_product(p_tenant uuid, p_product uuid, p_d jsonb, p_by uuid)
returns uuid
language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare
  v_id uuid := p_product;
  v_kind text := btrim(coalesce(p_d->>'product_kind', ''));
  v_item_type text;
  v_name text := btrim(coalesce(p_d->>'name', ''));
  v_cat_name text := nullif(btrim(coalesce(p_d->>'category', '')), '');
  v_comp_name text := nullif(btrim(coalesce(p_d->>'company', p_d->>'manufacturer', '')), '');
  v_unit_name text := coalesce(nullif(btrim(coalesce(p_d->>'unit_name', '')), ''), case when v_kind = 'lens' then 'pair' else 'pcs' end);
  v_track_exp boolean := coalesce((p_d->>'track_expiry')::boolean, false);
  v_tax text := coalesce(nullif(btrim(coalesce(p_d->>'tax_category', '')), ''), 'exempt');
  v_active boolean := coalesce((p_d->>'is_active')::boolean, true);
  v_cat uuid; v_man uuid; v_old optical_products;
  v_v jsonb; v_ord integer := 0; v_item_id uuid; v_no bigint; v_base_uid uuid;
  v_vlabel text; v_display text; v_vactive boolean; v_has_lots boolean;
  v_keep uuid[] := '{}'; v_existing_keep uuid[] := '{}';
  v_dups integer;
begin
  perform assert_active_member(p_tenant, p_by);
  if not has_key(p_by, 'manage_items') then raise exception 'NO_PERMISSION' using errcode = 'P0001'; end if;
  if v_kind not in ('glasses', 'lens', 'accessory') then raise exception 'BAD_PRODUCT_KIND' using errcode = 'P0001'; end if;
  if length(v_name) < 2 or length(v_name) > 100 then raise exception 'NAME_REQUIRED' using errcode = 'P0001'; end if;
  if length(v_unit_name) < 1 or length(v_unit_name) > 20 then raise exception 'UNIT_NAME_REQUIRED' using errcode = 'P0001'; end if;
  if v_tax not in ('exempt', 'vat13') then raise exception 'BAD_TAX' using errcode = 'P0001'; end if;
  if jsonb_typeof(p_d->'variants') <> 'array' or jsonb_array_length(p_d->'variants') = 0 then
    raise exception 'VARIANTS_REQUIRED' using errcode = 'P0001';
  end if;

  -- Check duplicate variant labels within the submitted list up front.
  select count(*) - count(distinct lower(btrim(coalesce(x->>'variant_label', '')))) into v_dups
    from jsonb_array_elements(p_d->'variants') x;
  if v_dups > 0 then raise exception 'DUPLICATE_VARIANT' using errcode = 'P0001'; end if;

  v_item_type := case v_kind when 'glasses' then 'optical_frame' when 'lens' then 'optical_lens' else 'optical_accessory' end;

  if v_cat_name is not null then
    insert into item_categories (tenant_id, name) values (p_tenant, v_cat_name) on conflict do nothing;
    select id into v_cat from item_categories where tenant_id = p_tenant and lower(btrim(name)) = lower(v_cat_name);
  end if;
  if v_comp_name is not null then
    insert into manufacturers (tenant_id, name) values (p_tenant, v_comp_name) on conflict do nothing;
    select id into v_man from manufacturers where tenant_id = p_tenant and lower(btrim(name)) = lower(v_comp_name);
  end if;

  if v_id is null then
    insert into optical_products (tenant_id, product_kind, category_id, manufacturer_id, name, default_unit_name, track_expiry, tax_category, notes, is_active)
    values (p_tenant, v_kind, v_cat, v_man, v_name, v_unit_name, v_track_exp, v_tax, nullif(btrim(p_d->>'notes'), ''), v_active)
    returning id into v_id;
  else
    select * into v_old from optical_products where id = v_id and tenant_id = p_tenant and deleted_at is null for update;
    if v_old.id is null then raise exception 'PRODUCT_NOT_FOUND' using errcode = 'P0001'; end if;
    if v_old.product_kind <> v_kind and exists (
      select 1 from optical_variant_details ov join item_batches ib on ib.item_id = ov.item_id where ov.product_id = v_id
    ) then
      raise exception 'TYPE_LOCKED' using errcode = 'P0001';
    end if;
    update optical_products set
      product_kind = v_kind, category_id = v_cat, manufacturer_id = v_man, name = v_name,
      default_unit_name = v_unit_name, track_expiry = v_track_exp, tax_category = v_tax,
      notes = nullif(btrim(p_d->>'notes'), ''), is_active = v_active
    where id = v_id;

    -- Collect kept existing variant IDs and temporarily rename their labels so swapping two labels in one edit never collides.
    select coalesce(array_agg((x->>'item_id')::uuid), '{}') into v_existing_keep
      from jsonb_array_elements(p_d->'variants') x
     where nullif(x->>'item_id', '') is not null;
    if cardinality(v_existing_keep) > 0 then
      update optical_variant_details set variant_label = '~' || item_id::text
       where tenant_id = p_tenant and product_id = v_id and item_id = any(v_existing_keep);
    end if;
  end if;

  for v_v in select * from jsonb_array_elements(p_d->'variants') loop
    v_ord := v_ord + 1;
    v_vlabel := btrim(coalesce(v_v->>'variant_label', ''));
    if length(v_vlabel) < 1 or length(v_vlabel) > 80 then raise exception 'VARIANT_LABEL_REQUIRED' using errcode = 'P0001'; end if;
    v_vactive := v_active and coalesce((v_v->>'is_active')::boolean, true);
    v_display := left(trim(concat_ws(' ', v_comp_name, v_name)) || ' — ' || v_vlabel, 120);
    v_item_id := nullif(v_v->>'item_id', '')::uuid;

    if v_item_id is null then
      insert into item_code_counters as c (tenant_id, next_no) values (p_tenant, 2)
      on conflict (tenant_id) do update set next_no = c.next_no + 1 returning next_no - 1 into v_no;

      insert into inventory_items (
        tenant_id, item_code, item_type, name, category_id, manufacturer_id, sku, tax_category,
        min_stock_level, reorder_level, allow_loose_sale, track_expiry, is_active
      ) values (
        p_tenant, 'ITM-' || lpad(v_no::text, 5, '0'), v_item_type, v_display, v_cat, v_man,
        nullif(btrim(v_v->>'sku'), ''), v_tax,
        nullif(btrim(coalesce(v_v->>'min_stock_level', '')), '')::numeric,
        nullif(btrim(coalesce(v_v->>'reorder_level', '')), '')::numeric,
        true, v_track_exp, v_vactive
      ) returning id into v_item_id;

      insert into item_units (tenant_id, item_id, name, factor_to_base, is_base, can_purchase, can_sell, sort)
      values (p_tenant, v_item_id, v_unit_name, 1, true, true, true, 0)
      returning id into v_base_uid;

      update inventory_items set default_purchase_unit_id = v_base_uid, default_sale_unit_id = v_base_uid
       where id = v_item_id;

      insert into optical_variant_details (
        item_id, tenant_id, product_id, variant_label, sort_order,
        frame_color, frame_size, frame_material, frame_rim,
        power_sph, power_cyl, lens_index, lens_coating
      ) values (
        v_item_id, p_tenant, v_id, v_vlabel, v_ord,
        nullif(btrim(v_v->>'frame_color'), ''), nullif(btrim(v_v->>'frame_size'), ''),
        nullif(btrim(v_v->>'frame_material'), ''), nullif(btrim(v_v->>'frame_rim'), ''),
        nullif(btrim(coalesce(v_v->>'power_sph', '')), '')::numeric,
        nullif(btrim(coalesce(v_v->>'power_cyl', '')), '')::numeric,
        nullif(btrim(v_v->>'lens_index'), ''), nullif(btrim(v_v->>'lens_coating'), '')
      );
    else
      if not exists (select 1 from optical_variant_details where tenant_id = p_tenant and product_id = v_id and item_id = v_item_id) then
        raise exception 'VARIANT_NOT_FOUND' using errcode = 'P0001';
      end if;
      v_has_lots := exists (select 1 from item_batches where item_id = v_item_id);

      update inventory_items set
        item_type = v_item_type, name = v_display, category_id = v_cat, manufacturer_id = v_man,
        sku = nullif(btrim(v_v->>'sku'), ''), tax_category = v_tax,
        min_stock_level = nullif(btrim(coalesce(v_v->>'min_stock_level', '')), '')::numeric,
        reorder_level = nullif(btrim(coalesce(v_v->>'reorder_level', '')), '')::numeric,
        track_expiry = v_track_exp, is_active = v_vactive
      where id = v_item_id and tenant_id = p_tenant;

      select id into v_base_uid from item_units where item_id = v_item_id and is_base limit 1;
      if not v_has_lots and v_base_uid is not null then
        update item_units set name = v_unit_name where id = v_base_uid and lower(btrim(name)) <> lower(v_unit_name);
      end if;

      update optical_variant_details set
        variant_label = v_vlabel, sort_order = v_ord,
        frame_color = nullif(btrim(v_v->>'frame_color'), ''),
        frame_size = nullif(btrim(v_v->>'frame_size'), ''),
        frame_material = nullif(btrim(v_v->>'frame_material'), ''),
        frame_rim = nullif(btrim(v_v->>'frame_rim'), ''),
        power_sph = nullif(btrim(coalesce(v_v->>'power_sph', '')), '')::numeric,
        power_cyl = nullif(btrim(coalesce(v_v->>'power_cyl', '')), '')::numeric,
        lens_index = nullif(btrim(v_v->>'lens_index'), ''),
        lens_coating = nullif(btrim(v_v->>'lens_coating'), '')
      where item_id = v_item_id and tenant_id = p_tenant;
    end if;

    -- Sync optional barcode for this variant against its base unit.
    delete from item_barcodes where item_id = v_item_id and tenant_id = p_tenant;
    if nullif(btrim(coalesce(v_v->>'barcode', '')), '') is not null and v_base_uid is not null then
      insert into item_barcodes (tenant_id, item_id, unit_id, barcode)
      values (p_tenant, v_item_id, v_base_uid, btrim(v_v->>'barcode'));
    end if;

    v_keep := v_keep || v_item_id;
  end loop;

  -- Variants removed from the form are deactivated (never hard-deleted so stock/sales history stays intact).
  update inventory_items set is_active = false
   where tenant_id = p_tenant
     and id in (select ov.item_id from optical_variant_details ov where ov.product_id = v_id and not (ov.item_id = any(v_keep)));

  insert into audit_log (tenant_id, actor_kind, actor_id, action, target_type, target_id, outcome, detail)
  values (p_tenant, 'member', p_by, case when p_product is null then 'optical_product.create' else 'optical_product.update' end,
          'optical_product', v_id::text, 'success',
          jsonb_build_object('name', v_name, 'kind', v_kind, 'category', v_cat_name, 'company', v_comp_name, 'variants', v_ord));
  return v_id;
exception when unique_violation then
  if sqlerrm like '%optical_variant_unique%' then raise exception 'DUPLICATE_VARIANT' using errcode = 'P0001'; end if;
  if sqlerrm like '%item_barcodes%' then raise exception 'BARCODE_TAKEN' using errcode = 'P0001'; end if;
  if sqlerrm like '%inventory_items_sku%' then raise exception 'SKU_TAKEN' using errcode = 'P0001'; end if;
  raise;
end $$;

revoke all on function save_optical_product(uuid, uuid, jsonb, uuid) from public, anon, authenticated;
grant execute on function save_optical_product(uuid, uuid, jsonb, uuid) to service_role;

-- ── 5. Respect track_expiry + merge non-batch ('NA') optical lots cleanly ─────
create or replace function item_batches_check()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  new.batch_no := upper(btrim(new.batch_no));
  if new.expiry_date is null and exists (
    select 1 from inventory_items where id = new.item_id and (item_type = 'medicine' or track_expiry)
  ) then
    raise exception 'EXPIRY_REQUIRED' using errcode = 'P0001';
  end if;
  return new;
end $$;

create or replace function post_opening_stock(
  p_tenant uuid, p_idempotency_key uuid, p_store uuid, p_lines jsonb, p_note text,
  p_by uuid, p_session_level text, p_device uuid
) returns uuid
language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare
  v_open uuid := gen_random_uuid(); v_post uuid; v_replayed boolean; l jsonb; v_n integer := 0; v_unit item_units; v_item inventory_items;
  v_batch uuid; v_cost_base numeric; v_mrp_base numeric; v_sale_base numeric; v_qty_base numeric; v_total numeric := 0; v_set tenant_settings;
  v_bno text; v_existing date; v_line uuid; v_needs_batch boolean;
begin
  if p_session_level not in ('A2', 'A3') then raise exception 'PASSWORD_REQUIRED' using errcode = 'P0001'; end if;
  perform assert_active_member(p_tenant, p_by);
  if coalesce(store_access(p_tenant, p_by, p_store), '') <> 'manage' then raise exception 'NO_STORE_ACCESS' using errcode = 'P0001'; end if;
  if not exists (select 1 from stores where id = p_store and tenant_id = p_tenant and is_active and is_receiving) then raise exception 'STORE_NOT_RECEIVING' using errcode = 'P0001'; end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then raise exception 'NO_LINES' using errcode = 'P0001'; end if;
  select * into v_set from tenant_settings where tenant_id = p_tenant;

  select b.posting_id, b.replayed into v_post, v_replayed
    from begin_posting(p_tenant, p_idempotency_key, 'opening_stock', v_open, p_by, p_session_level, p_device) b;
  if v_replayed then return (select id from stock_openings where posting_id = v_post); end if;
  insert into stock_openings (id, tenant_id, store_id, posting_id, note, posted_by) values (v_open, p_tenant, p_store, v_post, nullif(btrim(p_note), ''), p_by);

  for l in select * from jsonb_array_elements(p_lines) loop
    v_n := v_n + 1;
    select * into v_item from inventory_items where id = (l->>'item_id')::uuid and tenant_id = p_tenant and deleted_at is null;
    if v_item.id is null then raise exception 'ITEM_NOT_FOUND: line %', v_n using errcode = 'P0001'; end if;
    select * into v_unit from item_units where id = (l->>'unit_id')::uuid and item_id = v_item.id;
    if v_unit.id is null then raise exception 'UNIT_NOT_FOUND: line %', v_n using errcode = 'P0001'; end if;
    if coalesce((l->>'qty')::numeric, 0) <= 0 then raise exception 'BAD_QTY: line %', v_n using errcode = 'P0001'; end if;
    v_qty_base := round((l->>'qty')::numeric * v_unit.factor_to_base, 3);
    v_cost_base := round(coalesce((l->>'unit_cost')::numeric, 0) / v_unit.factor_to_base, 4);
    v_mrp_base := round(nullif(l->>'mrp', '')::numeric / v_unit.factor_to_base, 4);
    v_sale_base := round(coalesce(nullif(l->>'sale_price', '')::numeric, nullif(l->>'mrp', '')::numeric, coalesce((l->>'unit_cost')::numeric, 0)) / v_unit.factor_to_base, 4);
    if v_mrp_base is not null and v_sale_base > v_mrp_base and not v_set.allow_price_above_mrp then
      raise exception 'PRICE_ABOVE_MRP: line %', v_n using errcode = 'P0001';
    end if;
    v_needs_batch := v_item.item_type = 'medicine' or v_item.track_expiry;
    v_bno := upper(btrim(coalesce(nullif(l->>'batch_no', ''), case when v_needs_batch then null else 'NA' end)));
    if v_bno is null then raise exception 'BATCH_REQUIRED: line %', v_n using errcode = 'P0001'; end if;
    select expiry_date into v_existing from item_batches where item_id = v_item.id and batch_no = v_bno and expiry_date is distinct from nullif(l->>'expiry_date', '')::date limit 1;
    if found and coalesce(btrim(l->>'override_reason'), '') = '' then raise exception 'BATCH_EXPIRY_MISMATCH: line %', v_n using errcode = 'P0001'; end if;

    insert into item_batches (tenant_id, item_id, batch_no, mfg_date, expiry_date, source, unit_cost_base, mrp_base, sale_price_base)
    values (p_tenant, v_item.id, v_bno, nullif(l->>'mfg_date', '')::date, nullif(l->>'expiry_date', '')::date, 'opening', v_cost_base, v_mrp_base, v_sale_base)
    returning id into v_batch;
    v_line := gen_random_uuid();
    insert into stock_opening_lines (id, tenant_id, opening_id, line_no, item_id, unit_id, qty, factor_snapshot, batch_id, unit_cost)
    values (v_line, p_tenant, v_open, v_n, v_item.id, v_unit.id, (l->>'qty')::numeric, v_unit.factor_to_base, v_batch, coalesce((l->>'unit_cost')::numeric, 0));
    insert into stock_movements (tenant_id, store_id, batch_id, item_id, qty_base, kind, unit_cost_base, posting_id, doc_type, doc_id, doc_line_id, created_by, reason_code)
    values (p_tenant, p_store, v_batch, v_item.id, v_qty_base, 'opening', v_cost_base, v_post, 'opening_stock', v_open, v_line, p_by,
            case when coalesce(btrim(l->>'override_reason'), '') <> '' then 'expiry_override' end);
    v_total := v_total + round(v_qty_base * v_cost_base, 2);
  end loop;

  if v_total > 0 then
    perform post_journal(p_tenant, v_post, jsonb_build_array(
      jsonb_build_object('account', 'INVENTORY', 'debit', v_total, 'store_id', p_store, 'memo', 'Opening stock'),
      jsonb_build_object('account', 'OPENING_EQUITY', 'credit', v_total, 'memo', 'Opening stock')));
  end if;
  insert into audit_log (tenant_id, actor_kind, actor_id, session_level, action, target_type, target_id, outcome, detail)
  values (p_tenant, 'member', p_by, p_session_level, 'stock.opening', 'stock_opening', v_open::text, 'success',
          jsonb_build_object('store', p_store, 'lines', v_n, 'value', v_total));
  return v_open;
end $$;

create or replace function post_stock_adjustment(p_tenant uuid, p_idempotency_key uuid, p_store uuid, p_reason text, p_note text, p_lines jsonb,
                                                 p_by uuid, p_session_level text, p_device uuid)
returns uuid
language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare v_id uuid := gen_random_uuid(); v_post uuid; v_replayed boolean; v_fy text; v_no text; x jsonb; v_b item_batches; v_unit item_units;
        v_qty numeric; v_line uuid; v_loss numeric := 0; v_gain numeric := 0; v_entries jsonb := '[]';
begin
  if p_session_level not in ('A2', 'A3') then raise exception 'PASSWORD_REQUIRED' using errcode = 'P0001'; end if;
  perform assert_active_member(p_tenant, p_by);
  if not has_key(p_by, 'manage_stock') then raise exception 'NO_PERMISSION' using errcode = 'P0001'; end if;
  if coalesce(store_access(p_tenant, p_by, p_store), '') <> 'manage' then raise exception 'NO_STORE_ACCESS' using errcode = 'P0001'; end if;
  if p_reason not in ('damaged', 'expired', 'lost', 'theft', 'found', 'correction', 'internal_use', 'sample') then raise exception 'REASON_REQUIRED' using errcode = 'P0001'; end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then raise exception 'NO_LINES' using errcode = 'P0001'; end if;
  select b.posting_id, b.replayed into v_post, v_replayed from begin_posting(p_tenant, p_idempotency_key, 'stock_adjustment', v_id, p_by, p_session_level, p_device) b;
  if v_replayed then return (select id from stock_adjustments where posting_id = v_post); end if;
  select d.fiscal_year, d.doc_no into v_fy, v_no from doc_number(p_tenant, 'adjustment', 'ADJ') d;
  insert into stock_adjustments (id, tenant_id, adj_no, fiscal_year, store_id, reason_code, note, posted_by, posting_id)
  values (v_id, p_tenant, v_no, v_fy, p_store, p_reason, nullif(btrim(p_note), ''), p_by, v_post);

  for x in select * from jsonb_array_elements(p_lines) loop
    if nullif(x->>'batch_id', '') is not null then
      select * into v_b from item_batches where id = (x->>'batch_id')::uuid and tenant_id = p_tenant;
      if v_b.id is null then raise exception 'LOT_NOT_FOUND' using errcode = 'P0001'; end if;
      v_qty := round((x->>'qty_base')::numeric, 3);
    else
      if p_reason <> 'found' then raise exception 'LOT_REQUIRED' using errcode = 'P0001'; end if;
      select u.* into v_unit from item_units u join inventory_items it on it.id = u.item_id and it.tenant_id = p_tenant
       where u.id = (x->>'unit_id')::uuid and u.item_id = (x->>'item_id')::uuid;
      if v_unit.id is null then raise exception 'ITEM_NOT_FOUND' using errcode = 'P0001'; end if;
      if exists (select 1 from inventory_items where id = v_unit.item_id and (item_type = 'medicine' or track_expiry)) then
        if coalesce(btrim(x->>'batch_no'), '') = '' then raise exception 'BATCH_REQUIRED' using errcode = 'P0001'; end if;
        if nullif(x->>'expiry_date', '') is null then raise exception 'EXPIRY_REQUIRED' using errcode = 'P0001'; end if;
      end if;
      if nullif(x->>'mrp', '') is not null and coalesce(nullif(x->>'sale_price', '')::numeric, (x->>'mrp')::numeric) > (x->>'mrp')::numeric then
        raise exception 'PRICE_ABOVE_MRP' using errcode = 'P0001';
      end if;
      insert into item_batches (tenant_id, item_id, batch_no, expiry_date, source, unit_cost_base, mrp_base, sale_price_base)
      values (p_tenant, v_unit.item_id, upper(regexp_replace(btrim(coalesce(nullif(btrim(x->>'batch_no'), ''), 'NA')), '\s+', '', 'g')), nullif(x->>'expiry_date', '')::date, 'found',
              round(coalesce((x->>'unit_cost')::numeric, 0) / v_unit.factor_to_base, 4),
              round(nullif(x->>'mrp', '')::numeric / v_unit.factor_to_base, 4),
              round(coalesce(nullif(x->>'sale_price', '')::numeric, nullif(x->>'mrp', '')::numeric, coalesce((x->>'unit_cost')::numeric, 0)) / v_unit.factor_to_base, 4))
      returning * into v_b;
      v_qty := round((x->>'qty')::numeric * v_unit.factor_to_base, 3);
    end if;
    if v_qty is null or v_qty = 0 then raise exception 'BAD_QTY' using errcode = 'P0001'; end if;
    if p_reason = 'found' and v_qty < 0 then raise exception 'BAD_QTY' using errcode = 'P0001'; end if;
    if p_reason in ('damaged', 'expired', 'lost', 'theft', 'internal_use', 'sample') and v_qty > 0 then raise exception 'BAD_QTY' using errcode = 'P0001'; end if;
    v_line := gen_random_uuid();
    insert into stock_adjustment_lines (id, tenant_id, adjustment_id, item_id, batch_id, qty_base, unit_cost_base)
    values (v_line, p_tenant, v_id, v_b.item_id, v_b.id, v_qty, v_b.unit_cost_base);
    perform write_movement(p_tenant, p_store, v_b.id, v_b.item_id, v_qty, case when v_qty > 0 then 'adjustment_in' else 'adjustment_out' end,
                           v_b.unit_cost_base, v_post, 'stock_adjustment', v_id, v_line, p_reason, p_by);
    if v_qty > 0 then v_gain := v_gain + round(v_qty * v_b.unit_cost_base, 2); else v_loss := v_loss + round(-v_qty * v_b.unit_cost_base, 2); end if;
  end loop;
  if v_loss > 0 then v_entries := v_entries || jsonb_build_object('account', 'INV_LOSS', 'debit', v_loss, 'store_id', p_store, 'memo', v_no || ' ' || p_reason)
                                            || jsonb_build_object('account', 'INVENTORY', 'credit', v_loss, 'store_id', p_store, 'memo', v_no); end if;
  if v_gain > 0 then v_entries := v_entries || jsonb_build_object('account', 'INVENTORY', 'debit', v_gain, 'store_id', p_store, 'memo', v_no)
                                            || jsonb_build_object('account', 'INV_GAIN', 'credit', v_gain, 'store_id', p_store, 'memo', v_no || ' ' || p_reason); end if;
  if jsonb_array_length(v_entries) > 0 then perform post_journal(p_tenant, v_post, v_entries); end if;
  insert into audit_log (tenant_id, actor_kind, actor_id, session_level, action, target_type, target_id, outcome, detail)
  values (p_tenant, 'member', p_by, p_session_level, 'stock.adjust', 'stock_adjustment', v_id::text, 'success', jsonb_build_object('no', v_no, 'reason', p_reason, 'loss', v_loss, 'gain', v_gain));
  return v_id;
end $$;

create or replace function post_purchase_invoice(p_tenant uuid, p_idempotency_key uuid, p_vendor uuid, p_vendor_invoice_no text, p_vendor_invoice_date date, p_store uuid, p_lines jsonb, p_bill_discount numeric, p_round_off numeric, p_paid_cash numeric, p_paid_online numeric, p_online_channel text, p_note text, p_by uuid, p_session_level text, p_device uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_id uuid := gen_random_uuid(); v_post uuid; v_replayed boolean; v_fy text; v_no text; v_set tenant_settings; l jsonb; n integer := 0;
  v_unit item_units; v_item inventory_items; v_gross numeric; v_disc numeric; v_net numeric; v_tax numeric;
  v_sub numeric := 0; v_ldisc numeric := 0; v_taxable numeric := 0; v_taxsum numeric := 0; v_total numeric; v_bill numeric := round(coalesce(p_bill_discount, 0), 2);
  v_round numeric := round(coalesce(p_round_off, 0), 2); v_cash numeric := round(coalesce(p_paid_cash, 0), 2); v_online numeric := round(coalesce(p_paid_online, 0), 2);
  v_credit numeric; v_line uuid; v_batch uuid; v_qb numeric; v_fb numeric; v_cost_base numeric; v_inv_value numeric := 0; v_entries jsonb := '[]';
  r record; v_share numeric; v_today date; v_po_line uuid; v_pol purchase_order_lines; v_po uuid;
  v_pre numeric; v_bn text; v_mrp_b numeric; v_sp_b numeric; v_cost_new numeric; v_new_lot boolean; v_needs_batch boolean;
begin
  if p_session_level not in ('A2', 'A3') then raise exception 'PASSWORD_REQUIRED' using errcode = 'P0001'; end if;
  perform assert_active_member(p_tenant, p_by);
  if not has_key(p_by, 'manage_purchases') then raise exception 'NO_PERMISSION' using errcode = 'P0001'; end if;
  if coalesce(store_access(p_tenant, p_by, p_store), 'view') = 'view' then raise exception 'NO_STORE_ACCESS' using errcode = 'P0001'; end if;
  if not exists (select 1 from stores where id = p_store and tenant_id = p_tenant and is_active and is_receiving) then raise exception 'STORE_NOT_RECEIVING' using errcode = 'P0001'; end if;
  if not exists (select 1 from vendors where id = p_vendor and tenant_id = p_tenant and is_active) then raise exception 'VENDOR_NOT_FOUND' using errcode = 'P0001'; end if;
  if coalesce(btrim(p_vendor_invoice_no), '') = '' then raise exception 'BILL_NO_REQUIRED' using errcode = 'P0001'; end if;
  v_today := stock_today(p_tenant);
  if p_vendor_invoice_date is null or p_vendor_invoice_date > v_today then raise exception 'BAD_BILL_DATE' using errcode = 'P0001'; end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then raise exception 'NO_LINES' using errcode = 'P0001'; end if;
  if v_cash < 0 or v_online < 0 then raise exception 'BAD_PAYMENT' using errcode = 'P0001'; end if;
  if v_online > 0 and (p_online_channel is null or p_online_channel not in ('esewa', 'khalti', 'fonepay', 'bank_transfer', 'card', 'other')) then
    raise exception 'CHANNEL_REQUIRED' using errcode = 'P0001';
  end if;
  select * into v_set from tenant_settings where tenant_id = p_tenant;

  select b.posting_id, b.replayed into v_post, v_replayed from begin_posting(p_tenant, p_idempotency_key, 'purchase_invoice', v_id, p_by, p_session_level, p_device) b;
  if v_replayed then return (select id from purchase_invoices where posting_id = v_post); end if;
  select d.fiscal_year, d.doc_no into v_fy, v_no from doc_number(p_tenant, 'purchase', 'PUR') d;
  insert into purchase_invoices (id, tenant_id, purchase_no, fiscal_year, vendor_id, vendor_invoice_no, vendor_invoice_date, received_store_id,
                                 total, credit_amount, note, posted_by, posting_id)
  values (v_id, p_tenant, v_no, v_fy, p_vendor, btrim(p_vendor_invoice_no), p_vendor_invoice_date, p_store, 0, 0, nullif(btrim(p_note), ''), p_by, v_post);

  select coalesce(sum(g - round(g * coalesce((x->>'discount_pct')::numeric, 0) / 100, 2)), 0) into v_pre
    from (select x, round(coalesce((x->>'qty')::numeric, 0) * coalesce((x->>'unit_cost')::numeric, 0), 2) g from jsonb_array_elements(p_lines) x) s;

  for l in select * from jsonb_array_elements(p_lines) loop
    n := n + 1;
    select * into v_item from inventory_items where id = (l->>'item_id')::uuid and tenant_id = p_tenant and deleted_at is null;
    if v_item.id is null then raise exception 'ITEM_NOT_FOUND: line %', n using errcode = 'P0001'; end if;
    select * into v_unit from item_units where id = (l->>'unit_id')::uuid and item_id = v_item.id;
    if v_unit.id is null then raise exception 'UNIT_NOT_FOUND: line %', n using errcode = 'P0001'; end if;
    if coalesce((l->>'qty')::numeric, 0) <= 0 then raise exception 'BAD_QTY: line %', n using errcode = 'P0001'; end if;
    v_needs_batch := v_item.item_type = 'medicine' or v_item.track_expiry;
    if v_needs_batch then
      if nullif(l->>'expiry_date', '') is null then raise exception 'EXPIRY_REQUIRED: line %', n using errcode = 'P0001'; end if;
      if (l->>'expiry_date')::date <= p_vendor_invoice_date then raise exception 'EXPIRED_ON_ARRIVAL: line %', n using errcode = 'P0001'; end if;
      if (l->>'expiry_date')::date < v_today + v_set.min_receive_shelf_days and coalesce(btrim(l->>'short_expiry_reason'), '') = '' then
        raise exception 'SHORT_SHELF_LIFE: line %', n using errcode = 'P0001';
      end if;
    end if;
    v_gross := round((l->>'qty')::numeric * coalesce((l->>'unit_cost')::numeric, 0), 2);
    v_disc := round(v_gross * coalesce((l->>'discount_pct')::numeric, 0) / 100, 2);
    v_net := v_gross - v_disc;
    v_tax := round(v_net * coalesce((l->>'tax_rate')::numeric, 0) / 100, 2);
    if nullif(l->>'mrp', '') is not null and coalesce(nullif(l->>'sale_price', '')::numeric, (l->>'mrp')::numeric) > (l->>'mrp')::numeric and not v_set.allow_price_above_mrp then
      raise exception 'PRICE_ABOVE_MRP: line %', n using errcode = 'P0001';
    end if;
    v_po_line := nullif(l->>'po_line_id', '')::uuid;
    if v_po_line is not null then
      select pol.* into v_pol from purchase_order_lines pol join purchase_orders po on po.id = pol.po_id
       where pol.id = v_po_line and po.tenant_id = p_tenant and po.vendor_id = p_vendor and po.status in ('open', 'partially_received') and pol.item_id = v_item.id;
      if v_pol.id is null then raise exception 'PO_LINE_NOT_FOUND: line %', n using errcode = 'P0001'; end if;
      v_po := coalesce(v_po, v_pol.po_id);
    end if;
    v_line := gen_random_uuid();
    v_qb := round((l->>'qty')::numeric * v_unit.factor_to_base, 3);
    v_fb := round(coalesce((l->>'free_qty')::numeric, 0) * v_unit.factor_to_base, 3);
    v_bn := upper(btrim(coalesce(nullif(l->>'batch_no', ''), case when v_needs_batch then null else 'NA' end)));
    if v_bn is null then raise exception 'BATCH_REQUIRED: line %', n using errcode = 'P0001'; end if;
    v_mrp_b := round(nullif(l->>'mrp', '')::numeric / v_unit.factor_to_base, 4);
    v_sp_b := round(coalesce(nullif(l->>'sale_price', '')::numeric, nullif(l->>'mrp', '')::numeric, coalesce((l->>'unit_cost')::numeric, 0)) / v_unit.factor_to_base, 4);
    v_cost_new := round((v_net - case when v_pre > 0 then round(v_bill * v_net / v_pre, 2) else 0 end) / nullif(v_qb + v_fb, 0), 4);
    v_batch := null;
    -- D-152 + D-164: reuse an active lot of the same item, batch (incl. 'NA' for non-batch optical/consumable items),
    -- vendor, expiry, cost, MRP and sale price so Stock stays one clean row per item/variant/price.
    if v_bn is not null and (v_bn <> 'NA' or (not v_needs_batch and nullif(l->>'expiry_date', '') is null)) then
      select ib.id into v_batch from item_batches ib
       where ib.tenant_id = p_tenant and ib.item_id = v_item.id and ib.batch_no = v_bn and ib.source = 'purchase' and ib.status = 'active'
         and ib.vendor_id = p_vendor and ib.expiry_date is not distinct from nullif(l->>'expiry_date', '')::date
         and ib.unit_cost_base = v_cost_new and ib.mrp_base is not distinct from v_mrp_b and ib.sale_price_base = v_sp_b
       order by ib.created_at limit 1;
    end if;
    v_new_lot := v_batch is null;
    if v_new_lot then
      insert into item_batches (tenant_id, item_id, batch_no, mfg_date, expiry_date, source, vendor_id, unit_cost_base, mrp_base, sale_price_base)
      values (p_tenant, v_item.id, v_bn, nullif(l->>'mfg_date', '')::date, nullif(l->>'expiry_date', '')::date, 'purchase', p_vendor, coalesce(v_cost_new, 0), v_mrp_b, v_sp_b)
      returning id into v_batch;
    end if;
    insert into purchase_invoice_lines (id, tenant_id, purchase_id, line_no, item_id, unit_id, qty, free_qty, factor_snapshot, unit_cost, discount_pct, discount_amount,
                                        tax_rate, tax_amount, line_net, batch_no, mfg_date, expiry_date, mrp, sale_price, batch_id, po_line_id)
    values (v_line, p_tenant, v_id, n, v_item.id, v_unit.id, (l->>'qty')::numeric, coalesce((l->>'free_qty')::numeric, 0), v_unit.factor_to_base,
            coalesce((l->>'unit_cost')::numeric, 0), coalesce((l->>'discount_pct')::numeric, 0), v_disc, coalesce((l->>'tax_rate')::numeric, 0), v_tax, v_net,
            v_bn, nullif(l->>'mfg_date', '')::date, nullif(l->>'expiry_date', '')::date,
            nullif(l->>'mrp', '')::numeric, nullif(l->>'sale_price', '')::numeric, v_batch, v_po_line);
    if v_new_lot then update item_batches set purchase_invoice_line_id = v_line where id = v_batch; end if;
    v_sub := v_sub + v_gross; v_ldisc := v_ldisc + v_disc; v_taxable := v_taxable + v_net; v_taxsum := v_taxsum + v_tax;
  end loop;

  if v_bill > v_taxable then raise exception 'BAD_DISCOUNT' using errcode = 'P0001'; end if;
  if v_bill > 0 and v_taxable > 0 then v_taxsum := round(v_taxsum * (v_taxable - v_bill) / v_taxable, 2); end if;
  v_total := v_taxable - v_bill + v_taxsum + v_round;
  if v_cash + v_online > v_total then raise exception 'OVERPAYMENT' using errcode = 'P0001'; end if;
  v_credit := v_total - v_cash - v_online;

  for r in select * from purchase_invoice_lines where purchase_id = v_id order by line_no loop
    v_share := case when v_taxable > 0 then round(v_bill * r.line_net / v_taxable, 2) else 0 end;
    v_cost_base := round((r.line_net - v_share) / (r.base_qty + r.free_base_qty), 4);
    update item_batches set unit_cost_base = v_cost_base where id = r.batch_id and unit_cost_base <> v_cost_base and purchase_invoice_line_id = r.id;
    perform write_movement(p_tenant, p_store, r.batch_id, r.item_id, r.base_qty + r.free_base_qty, 'purchase', v_cost_base, v_post, 'purchase_invoice', v_id, r.id, null, p_by);
    v_inv_value := v_inv_value + (r.line_net - v_share);
  end loop;

  for r in select distinct pol.po_id from purchase_invoice_lines l join purchase_order_lines pol on pol.id = l.po_line_id where l.purchase_id = v_id loop
    perform po_refresh_status(r.po_id);
  end loop;
  update purchase_invoices set po_id = v_po, subtotal = v_sub, line_discount_total = v_ldisc, bill_discount = v_bill, taxable_amount = v_taxable - v_bill,
         tax_amount = v_taxsum, round_off = v_round, total = v_total, paid_cash = v_cash, paid_online = v_online,
         online_channel = case when v_online > 0 then p_online_channel end, credit_amount = v_credit
   where id = v_id;

  v_entries := jsonb_build_array(jsonb_build_object('account', 'INVENTORY', 'debit', v_inv_value, 'store_id', p_store, 'vendor_id', p_vendor, 'memo', v_no));
  if v_taxsum > 0 then v_entries := v_entries || jsonb_build_object('account', 'TAX_RECEIVABLE', 'debit', v_taxsum, 'vendor_id', p_vendor, 'memo', v_no); end if;
  if v_round > 0 then v_entries := v_entries || jsonb_build_object('account', 'ROUNDING', 'debit', v_round, 'memo', v_no); end if;
  if v_round < 0 then v_entries := v_entries || jsonb_build_object('account', 'ROUNDING', 'credit', -v_round, 'memo', v_no); end if;
  if v_cash > 0 then v_entries := v_entries || jsonb_build_object('account', 'CASH', 'credit', v_cash, 'channel', 'cash', 'vendor_id', p_vendor, 'memo', v_no); end if;
  if v_online > 0 then v_entries := v_entries || jsonb_build_object('account', 'BANK', 'credit', v_online, 'channel', p_online_channel, 'vendor_id', p_vendor, 'memo', v_no); end if;
  if v_credit > 0 then v_entries := v_entries || jsonb_build_object('account', 'AP_VENDORS', 'credit', v_credit, 'vendor_id', p_vendor, 'memo', v_no); end if;
  if v_total > 0 then perform post_journal(p_tenant, v_post, v_entries); end if;

  insert into audit_log (tenant_id, actor_kind, actor_id, session_level, action, target_type, target_id, outcome, detail)
  values (p_tenant, 'member', p_by, p_session_level, 'purchase.post', 'purchase_invoice', v_id::text, 'success',
          jsonb_build_object('no', v_no, 'vendor', p_vendor, 'bill', btrim(p_vendor_invoice_no), 'total', v_total, 'credit', v_credit));
  return v_id;
exception when unique_violation then
  if sqlerrm like '%purchase_invoices_no_duplicate%' then raise exception 'DUPLICATE_BILL' using errcode = 'P0001'; end if;
  raise;
end $function$;
