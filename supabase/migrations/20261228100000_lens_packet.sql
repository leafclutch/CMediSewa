-- =============================================================================
-- 0074 LENS STOCK IN THE PACKET'S FORMAT (owner, D-166).
--  A lens packet reads: name, model code, type, index, diameter, coating (the same for every
--  packet of that lens) and SPH, CYL, thickness (this packet). The first group moves to
--  optical_products; each power keeps SPH and CYL, plus ADD (bifocal / progressive) and thickness.
--  Axis, vision and PD belong to the customer's prescription, not to stock.
--  save_optical_product (same signature and grants): new lenses count in pcs, an empty CYL is
--  0.00, the same power can't be entered twice, 600 powers at most.
-- =============================================================================

alter table optical_products
  add column lens_design  text check (lens_design in ('single_vision', 'bifocal', 'progressive')),
  add column lens_index   text check (length(lens_index) <= 20),
  add column diameter_mm  numeric(4,1) check (diameter_mm between 5 and 100),
  add column lens_coating text check (length(lens_coating) <= 60),
  add column model_code   text check (length(model_code) <= 40);

alter table optical_variant_details
  add column power_add    numeric(4,2) check (power_add between 0.25 and 6),
  add column thickness_mm numeric(4,2) check (thickness_mm > 0 and thickness_mm <= 30);

-- Index and coating move up when every power of the lens agrees; otherwise they stay where they are.
with same as (
  select product_id, min(lens_index) ix from optical_variant_details
   group by product_id having count(distinct lens_index) = 1 and count(lens_index) = count(*)
), up as (
  update optical_products p set lens_index = s.ix from same s where p.id = s.product_id and p.product_kind = 'lens' returning p.id
)
update optical_variant_details v set lens_index = null from up where v.product_id = up.id;

with same as (
  select product_id, min(lens_coating) co from optical_variant_details
   group by product_id having count(distinct lens_coating) = 1 and count(lens_coating) = count(*)
), up as (
  update optical_products p set lens_coating = s.co from same s where p.id = s.product_id and p.product_kind = 'lens' returning p.id
)
update optical_variant_details v set lens_coating = null from up where v.product_id = up.id;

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
  v_unit_name text := coalesce(nullif(btrim(coalesce(p_d->>'unit_name', '')), ''), 'pcs');
  v_track_exp boolean := coalesce((p_d->>'track_expiry')::boolean, false);
  v_tax text := coalesce(nullif(btrim(coalesce(p_d->>'tax_category', '')), ''), 'exempt');
  v_active boolean := coalesce((p_d->>'is_active')::boolean, true);
  v_cat uuid; v_man uuid; v_old optical_products;
  v_v jsonb; v_ord integer := 0; v_item_id uuid; v_no bigint; v_base_uid uuid;
  v_vlabel text; v_display text; v_vactive boolean; v_has_lots boolean;
  v_keep uuid[] := '{}'; v_existing_keep uuid[] := '{}';
  v_dups integer; v_sph numeric; v_cyl numeric; v_add numeric;
  v_design text := nullif(btrim(coalesce(p_d->>'lens_design', '')), '');
  v_index text := nullif(btrim(coalesce(p_d->>'lens_index', '')), '');
  v_diam numeric := nullif(btrim(coalesce(p_d->>'diameter_mm', '')), '')::numeric;
  v_coat text := nullif(btrim(coalesce(p_d->>'lens_coating', '')), '');
  v_code text := nullif(btrim(coalesce(p_d->>'model_code', '')), '');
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

  if jsonb_array_length(p_d->'variants') > 600 then raise exception 'TOO_MANY_VARIANTS' using errcode = 'P0001'; end if;
  if v_kind <> 'lens' then v_design := null; v_index := null; v_diam := null; v_coat := null; v_code := null; end if;

  -- Check duplicate variant labels within the submitted list up front.
  select count(*) - count(distinct lower(btrim(coalesce(x->>'variant_label', '')))) into v_dups
    from jsonb_array_elements(p_d->'variants') x;
  if v_dups > 0 then raise exception 'DUPLICATE_VARIANT' using errcode = 'P0001'; end if;
  -- The same lens power is the same lens, whatever it is called (-1 and -1.00, Plano and 0.00).
  if v_kind = 'lens' then
    select count(*) - count(distinct (s, c, a)) into v_dups from (
      select (x->>'power_sph')::numeric s, coalesce(nullif(btrim(x->>'power_cyl'), '')::numeric, 0) c, coalesce(nullif(btrim(x->>'power_add'), '')::numeric, 0) a
        from jsonb_array_elements(p_d->'variants') x where nullif(btrim(coalesce(x->>'power_sph', '')), '') is not null) p;
    if v_dups > 0 then raise exception 'DUPLICATE_POWER' using errcode = 'P0001'; end if;
  end if;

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
    insert into optical_products (tenant_id, product_kind, category_id, manufacturer_id, name, default_unit_name, track_expiry, tax_category, notes, is_active,
                                  lens_design, lens_index, diameter_mm, lens_coating, model_code)
    values (p_tenant, v_kind, v_cat, v_man, v_name, v_unit_name, v_track_exp, v_tax, nullif(btrim(p_d->>'notes'), ''), v_active,
            v_design, v_index, v_diam, v_coat, v_code)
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
      notes = nullif(btrim(p_d->>'notes'), ''), is_active = v_active,
      lens_design = v_design, lens_index = v_index, diameter_mm = v_diam, lens_coating = v_coat, model_code = v_code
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
    v_sph := nullif(btrim(coalesce(v_v->>'power_sph', '')), '')::numeric;
    v_cyl := nullif(btrim(coalesce(v_v->>'power_cyl', '')), '')::numeric;
    if v_sph is not null then v_cyl := coalesce(v_cyl, 0); end if;   -- a sphere is CYL 0.00
    v_add := nullif(btrim(coalesce(v_v->>'power_add', '')), '')::numeric;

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
        power_sph, power_cyl, power_add, thickness_mm, lens_index, lens_coating
      ) values (
        v_item_id, p_tenant, v_id, v_vlabel, v_ord,
        nullif(btrim(v_v->>'frame_color'), ''), nullif(btrim(v_v->>'frame_size'), ''),
        nullif(btrim(v_v->>'frame_material'), ''), nullif(btrim(v_v->>'frame_rim'), ''),
        v_sph, v_cyl, v_add, nullif(btrim(coalesce(v_v->>'thickness_mm', '')), '')::numeric,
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
        power_sph = v_sph, power_cyl = v_cyl, power_add = v_add,
        thickness_mm = nullif(btrim(coalesce(v_v->>'thickness_mm', '')), '')::numeric,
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

notify pgrst, 'reload schema';
