-- =============================================================================
-- 0077 DELETE A STOCK ITEM (owner, D-169). An item with no purchase, order, sale or prescription can
-- be deleted. The ledger stays append-only: what is still on the shelf is taken out with a stock
-- adjustment that undoes the entry that brought it in (opening stock -> OPENING_EQUITY, found
-- stock -> INV_GAIN), so profit and loss never shows a loss for a typing mistake. The item is then
-- soft-deleted; its barcode, SKU and optical variant are freed for use again.
-- =============================================================================

grant update on inventory_items, optical_products to ledger_writer;
grant select, delete on item_barcodes, optical_variant_details to ledger_writer;
grant select on optical_products, batch_recalls to ledger_writer;

-- Why items can't be deleted: { item_id: 'purchases' | 'sales' | 'busy' }. Items not listed can be.
-- Runs as ledger_writer because the app itself may not read prescriptions; it only returns the reason.
create or replace function item_delete_blocks(p_tenant uuid, p_items uuid[])
returns jsonb
language sql stable security definer
set search_path = pg_catalog, public
as $$
  with why as (
    select item_id, 1 rank, 'purchases' why from purchase_invoice_lines where tenant_id = p_tenant and item_id = any (p_items)
    union all select item_id, 1, 'purchases' from purchase_order_lines where tenant_id = p_tenant and item_id = any (p_items)
    union all select item_id, 1, 'purchases' from item_batches where tenant_id = p_tenant and item_id = any (p_items) and source = 'purchase'
    union all select item_id, 2, 'sales' from invoice_lines where tenant_id = p_tenant and item_id = any (p_items)
    union all select item_id, 2, 'sales' from prescription_items where tenant_id = p_tenant and item_id = any (p_items)
    union all select item_id, 2, 'sales' from batch_recalls where tenant_id = p_tenant and item_id = any (p_items)
    union all select item_id, 3, 'busy' from stock_balances where tenant_id = p_tenant and item_id = any (p_items) and qty_reserved > 0
    union all select i.item_id, 3, 'busy' from stock_transfer_items i join stock_transfers t on t.id = i.transfer_id
               where i.tenant_id = p_tenant and i.item_id = any (p_items) and t.status in ('requested', 'approved', 'dispatched')
    union all select l.item_id, 3, 'busy' from stock_count_lines l join stock_counts k on k.id = l.count_id
               where l.tenant_id = p_tenant and l.item_id = any (p_items) and k.status = 'counting')
  select coalesce(jsonb_object_agg(item_id, why), '{}') from (select distinct on (item_id) item_id, why from why order by item_id, rank) w;
$$;

-- All or nothing. A repeat of the same call finds the items gone (ITEM_NOT_FOUND), so it can't post twice.
create or replace function delete_stock_items(p_tenant uuid, p_items uuid[], p_by uuid, p_session_level text, p_device uuid)
returns integer
language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare v_n integer; v_why jsonb; s record; b record; v_id uuid; v_post uuid; v_fy text; v_no text; v_line uuid; v_amt numeric;
        v_open numeric; v_gain numeric; v_entries jsonb; v_products uuid[];
begin
  if p_session_level not in ('A2', 'A3') then raise exception 'PASSWORD_REQUIRED' using errcode = 'P0001'; end if;
  perform assert_active_member(p_tenant, p_by);
  if not has_key(p_by, 'manage_items') then raise exception 'NO_PERMISSION' using errcode = 'P0001'; end if;
  if coalesce(cardinality(p_items), 0) = 0 then raise exception 'ITEM_NOT_FOUND' using errcode = 'P0001'; end if;

  perform 1 from inventory_items where tenant_id = p_tenant and id = any (p_items) and deleted_at is null order by id for update;
  get diagnostics v_n = row_count;
  if v_n <> (select count(distinct x) from unnest(p_items) x) then raise exception 'ITEM_NOT_FOUND' using errcode = 'P0001'; end if;
  perform 1 from stock_balances where tenant_id = p_tenant and item_id = any (p_items) order by store_id, batch_id for update;

  v_why := item_delete_blocks(p_tenant, p_items);
  if exists (select 1 from jsonb_each_text(v_why) where value = 'purchases') then raise exception 'ITEM_HAS_PURCHASES' using errcode = 'P0001'; end if;
  if exists (select 1 from jsonb_each_text(v_why) where value = 'sales') then raise exception 'ITEM_HAS_SALES' using errcode = 'P0001'; end if;
  if v_why <> '{}' then raise exception 'ITEM_BUSY' using errcode = 'P0001'; end if;

  for s in select distinct store_id from stock_balances where tenant_id = p_tenant and item_id = any (p_items) and qty_on_hand > 0 order by store_id loop
    if not has_key(p_by, 'manage_stock') then raise exception 'NO_PERMISSION' using errcode = 'P0001'; end if;
    if coalesce(store_access(p_tenant, p_by, s.store_id), '') <> 'manage' then raise exception 'NO_STORE_ACCESS' using errcode = 'P0001'; end if;
    v_id := gen_random_uuid(); v_open := 0; v_gain := 0; v_entries := '[]';
    select bp.posting_id into v_post from begin_posting(p_tenant, gen_random_uuid(), 'stock_adjustment', v_id, p_by, p_session_level, p_device) bp;
    select d.fiscal_year, d.doc_no into v_fy, v_no from doc_number(p_tenant, 'adjustment', 'ADJ') d;
    insert into stock_adjustments (id, tenant_id, adj_no, fiscal_year, store_id, reason_code, note, posted_by, posting_id)
    values (v_id, p_tenant, v_no, v_fy, s.store_id, 'correction', 'Item deleted', p_by, v_post);
    for b in select k.batch_id, k.item_id, k.qty_on_hand, ib.unit_cost_base, ib.source from stock_balances k join item_batches ib on ib.id = k.batch_id
              where k.tenant_id = p_tenant and k.store_id = s.store_id and k.item_id = any (p_items) and k.qty_on_hand > 0 loop
      v_line := gen_random_uuid();
      insert into stock_adjustment_lines (id, tenant_id, adjustment_id, item_id, batch_id, qty_base, unit_cost_base)
      values (v_line, p_tenant, v_id, b.item_id, b.batch_id, -b.qty_on_hand, b.unit_cost_base);
      perform write_movement(p_tenant, s.store_id, b.batch_id, b.item_id, -b.qty_on_hand, 'adjustment_out', b.unit_cost_base, v_post,
                             'stock_adjustment', v_id, v_line, 'correction', p_by);
      v_amt := round(b.qty_on_hand * b.unit_cost_base, 2);
      if b.source = 'opening' then v_open := v_open + v_amt; else v_gain := v_gain + v_amt; end if;
    end loop;
    if v_open > 0 then v_entries := v_entries || jsonb_build_object('account', 'OPENING_EQUITY', 'debit', v_open, 'memo', v_no || ' item deleted'); end if;
    if v_gain > 0 then v_entries := v_entries || jsonb_build_object('account', 'INV_GAIN', 'debit', v_gain, 'store_id', s.store_id, 'memo', v_no || ' item deleted'); end if;
    if v_open + v_gain > 0 then
      perform post_journal(p_tenant, v_post, v_entries || jsonb_build_object('account', 'INVENTORY', 'credit', v_open + v_gain, 'store_id', s.store_id, 'memo', v_no));
    end if;
  end loop;

  insert into audit_log (tenant_id, actor_kind, actor_id, session_level, action, target_type, target_id, outcome, detail)
  select p_tenant, 'member', p_by, p_session_level, 'item.delete', 'inventory_item', id::text, 'success', jsonb_build_object('name', name, 'code', item_code)
    from inventory_items where tenant_id = p_tenant and id = any (p_items);
  select coalesce(array_agg(distinct product_id), '{}') into v_products from optical_variant_details where tenant_id = p_tenant and item_id = any (p_items);
  delete from item_barcodes where tenant_id = p_tenant and item_id = any (p_items);
  delete from optical_variant_details where tenant_id = p_tenant and item_id = any (p_items);
  update inventory_items set deleted_at = now(), is_active = false, sku = null where tenant_id = p_tenant and id = any (p_items);
  update optical_products p set deleted_at = now(), is_active = false
   where p.tenant_id = p_tenant and p.id = any (v_products) and not exists (select 1 from optical_variant_details v where v.product_id = p.id);
  return v_n;
end $$;

grant create on schema public to ledger_writer;
alter function item_delete_blocks(uuid, uuid[]) owner to ledger_writer;
alter function delete_stock_items(uuid, uuid[], uuid, text, uuid) owner to ledger_writer;
revoke create on schema public from ledger_writer;
revoke all on function item_delete_blocks(uuid, uuid[]) from public, anon, authenticated;
revoke all on function delete_stock_items(uuid, uuid[], uuid, text, uuid) from public, anon, authenticated;
grant execute on function item_delete_blocks(uuid, uuid[]) to service_role;
grant execute on function delete_stock_items(uuid, uuid[], uuid, text, uuid) to service_role;
