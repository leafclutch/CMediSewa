-- =============================================================================
-- 0078 EDIT STOCK PRICES (owner, D-170). Cost, MRP and sale price of a lot can be corrected from
-- Admin -> Stock by the clinic admin, or by staff whose role has set_prices. The key existed but
-- nothing used it, and the Pharmacy role carried it: it is taken off every role here, so only the
-- admin can edit prices until they tick it for someone.
-- MRP and sale price: later sales only. Cost: what is still on the shelf is revalued by an adjustment
-- in each store (in at the new cost, out at the old), against OPENING_EQUITY for opening stock and
-- INV_GAIN / INV_LOSS otherwise. Past sales and the vendor's bill are not touched.
-- =============================================================================

update role_templates set permissions = array_remove(permissions, 'set_prices') where 'set_prices' = any (permissions);
update tenant_roles set permissions = array_remove(permissions, 'set_prices') where 'set_prices' = any (permissions);

alter table batch_price_history
  add column old_mrp numeric(14,4), add column new_mrp numeric(14,4),
  add column old_cost numeric(14,4), add column new_cost numeric(14,4);
comment on table batch_price_history is 'One row per price correction of a lot (D-170): sale price, MRP and cost per base unit, before and after.';

grant update (mrp_base, sale_price_base) on item_batches to ledger_writer;
grant select, insert on batch_price_history to ledger_writer;
grant usage, select on sequence batch_price_history_id_seq to ledger_writer;

-- Prices are per p_unit; null keeps the current one. Returns false when nothing differs (so a repeat posts nothing).
create or replace function edit_batch_prices(p_tenant uuid, p_batch uuid, p_unit uuid, p_cost numeric, p_mrp numeric, p_sale numeric,
                                             p_reason text, p_by uuid, p_session_level text, p_device uuid)
returns boolean
language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare b item_batches; f numeric; v_cost numeric; v_mrp numeric; v_sale numeric; v_reason text := btrim(left(coalesce(p_reason, ''), 250));
        s record; v_id uuid; v_post uuid; v_fy text; v_no text; v_in uuid; v_out uuid; v_diff numeric; v_acc text;
begin
  if p_session_level not in ('A2', 'A3') then raise exception 'PASSWORD_REQUIRED' using errcode = 'P0001'; end if;
  perform assert_active_member(p_tenant, p_by);
  if not has_key(p_by, 'set_prices') then raise exception 'NO_PERMISSION' using errcode = 'P0001'; end if;
  if v_reason = '' then raise exception 'REASON_REQUIRED' using errcode = 'P0001'; end if;
  if least(p_cost, p_mrp, p_sale) < 0 then raise exception 'BAD_PRICE' using errcode = 'P0001'; end if;
  select * into b from item_batches where id = p_batch and tenant_id = p_tenant for update;
  if b.id is null then raise exception 'LOT_NOT_FOUND' using errcode = 'P0001'; end if;
  select factor_to_base into f from item_units where id = p_unit and item_id = b.item_id and tenant_id = p_tenant;
  if f is null then raise exception 'ITEM_NOT_FOUND' using errcode = 'P0001'; end if;
  v_cost := coalesce(round(p_cost / f, 4), b.unit_cost_base);
  v_mrp := coalesce(round(p_mrp / f, 4), b.mrp_base);
  v_sale := coalesce(round(p_sale / f, 4), b.sale_price_base);
  if v_cost = b.unit_cost_base and v_mrp is not distinct from b.mrp_base and v_sale = b.sale_price_base then return false; end if;
  if (v_mrp is distinct from b.mrp_base or v_sale <> b.sale_price_base) and v_sale > v_mrp
     and not coalesce((select allow_price_above_mrp from tenant_settings where tenant_id = p_tenant), false) then
    raise exception 'PRICE_ABOVE_MRP' using errcode = 'P0001';
  end if;

  if v_cost <> b.unit_cost_base then
    -- Goods on the road arrive at the cost they left with, so they have to arrive first.
    if exists (select 1 from stock_transfer_lines l join stock_transfers t on t.id = l.transfer_id
                where l.tenant_id = p_tenant and l.batch_id = p_batch and t.status = 'dispatched') then
      raise exception 'LOT_IN_TRANSFER' using errcode = 'P0001';
    end if;
    for s in select store_id, qty_on_hand q from stock_balances where tenant_id = p_tenant and batch_id = p_batch and qty_on_hand > 0 order by store_id for update loop
      v_id := gen_random_uuid(); v_in := gen_random_uuid(); v_out := gen_random_uuid();
      select bp.posting_id into v_post from begin_posting(p_tenant, gen_random_uuid(), 'stock_adjustment', v_id, p_by, p_session_level, p_device) bp;
      select d.fiscal_year, d.doc_no into v_fy, v_no from doc_number(p_tenant, 'adjustment', 'ADJ') d;
      insert into stock_adjustments (id, tenant_id, adj_no, fiscal_year, store_id, reason_code, note, posted_by, posting_id)
      values (v_id, p_tenant, v_no, v_fy, s.store_id, 'correction', 'Cost corrected: ' || v_reason, p_by, v_post);
      insert into stock_adjustment_lines (id, tenant_id, adjustment_id, item_id, batch_id, qty_base, unit_cost_base)
      values (v_in, p_tenant, v_id, b.item_id, p_batch, s.q, v_cost), (v_out, p_tenant, v_id, b.item_id, p_batch, -s.q, b.unit_cost_base);
      -- In before out: stock on hold for customers never drops below what is held.
      perform write_movement(p_tenant, s.store_id, p_batch, b.item_id, s.q, 'adjustment_in', v_cost, v_post, 'stock_adjustment', v_id, v_in, 'price_correction', p_by);
      perform write_movement(p_tenant, s.store_id, p_batch, b.item_id, -s.q, 'adjustment_out', b.unit_cost_base, v_post, 'stock_adjustment', v_id, v_out, 'price_correction', p_by);
      v_diff := round(s.q * (v_cost - b.unit_cost_base), 2);
      if v_diff <> 0 then
        v_acc := case when b.source = 'opening' then 'OPENING_EQUITY' when v_diff > 0 then 'INV_GAIN' else 'INV_LOSS' end;
        perform post_journal(p_tenant, v_post, jsonb_build_array(
          jsonb_build_object('account', 'INVENTORY', case when v_diff > 0 then 'debit' else 'credit' end, abs(v_diff), 'store_id', s.store_id, 'memo', v_no),
          jsonb_build_object('account', v_acc, case when v_diff > 0 then 'credit' else 'debit' end, abs(v_diff), 'memo', v_no || ' cost corrected')
            || case when v_acc = 'OPENING_EQUITY' then '{}'::jsonb else jsonb_build_object('store_id', s.store_id) end));
      end if;
    end loop;
  end if;

  update item_batches set unit_cost_base = v_cost, mrp_base = v_mrp, sale_price_base = v_sale where id = p_batch;
  insert into batch_price_history (tenant_id, batch_id, old_price, new_price, old_mrp, new_mrp, old_cost, new_cost, reason, changed_by)
  values (p_tenant, p_batch, b.sale_price_base, v_sale, b.mrp_base, v_mrp, b.unit_cost_base, v_cost, v_reason, p_by);
  insert into audit_log (tenant_id, actor_kind, actor_id, session_level, action, target_type, target_id, outcome, reason, detail)
  values (p_tenant, 'member', p_by, p_session_level, 'stock.price_edit', 'item_batch', p_batch::text, 'success', v_reason,
          jsonb_build_object('batch', b.batch_no, 'old', jsonb_build_object('cost', b.unit_cost_base, 'mrp', b.mrp_base, 'sale', b.sale_price_base),
                             'new', jsonb_build_object('cost', v_cost, 'mrp', v_mrp, 'sale', v_sale)));
  return true;
end $$;

-- Voiding a bill reverses its original cost, so a lot whose cost was corrected must be put back first.
create or replace function void_purchase_invoice(p_tenant uuid, p_idempotency_key uuid, p_invoice uuid, p_reason text, p_by uuid, p_session_level text, p_reauth_at timestamp with time zone, p_device uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare pi purchase_invoices; v_rev uuid; r record;
begin
  if p_session_level not in ('A2', 'A3') or p_reauth_at is null or p_reauth_at < now() - interval '5 minutes' then raise exception 'REAUTH_REQUIRED' using errcode = 'P0001'; end if;
  perform assert_active_member(p_tenant, p_by);
  if not has_key(p_by, 'manage_purchases') then raise exception 'NO_PERMISSION' using errcode = 'P0001'; end if;
  if coalesce(btrim(p_reason), '') = '' then raise exception 'REASON_REQUIRED' using errcode = 'P0001'; end if;
  select * into pi from purchase_invoices where id = p_invoice and tenant_id = p_tenant for update;
  if pi.id is null then raise exception 'PURCHASE_NOT_FOUND' using errcode = 'P0001'; end if;
  if pi.status = 'void' then raise exception 'ALREADY_VOID' using errcode = 'P0001'; end if;
  if exists (select 1 from vendor_payment_allocations where purchase_invoice_id = p_invoice) then raise exception 'HAS_PAYMENTS' using errcode = 'P0001'; end if;
  -- D-152: lots can be shared with other bills (same batch, same cost), so the test is whether what
  -- this bill brought in is still free on the shelf of the receiving store, lot by lot.
  if exists (select 1 from (select l.batch_id, sum(l.base_qty + l.free_base_qty) q from purchase_invoice_lines l where l.purchase_id = p_invoice group by l.batch_id) t
               left join stock_balances b on b.tenant_id = p_tenant and b.store_id = pi.received_store_id and b.batch_id = t.batch_id
              where coalesce(b.qty_on_hand - b.qty_reserved, 0) < t.q) then
    raise exception 'LOTS_ALREADY_USED' using errcode = 'P0001';
  end if;
  if exists (select 1 from stock_movements m join item_batches ib on ib.id = m.batch_id
              where m.tenant_id = p_tenant and m.doc_type = 'purchase_invoice' and m.doc_id = p_invoice and m.kind = 'purchase' and m.unit_cost_base <> ib.unit_cost_base
                and exists (select 1 from batch_price_history h where h.batch_id = ib.id and h.new_cost <> h.old_cost)) then
    raise exception 'COST_CORRECTED' using errcode = 'P0001';
  end if;
  v_rev := reverse_posting(p_tenant, pi.posting_id, p_idempotency_key, p_by, p_session_level, p_device, 'void ' || pi.purchase_no || ': ' || btrim(p_reason));
  for r in select l.*, ib.unit_cost_base from purchase_invoice_lines l join item_batches ib on ib.id = l.batch_id where l.purchase_id = p_invoice loop
    perform write_movement(p_tenant, pi.received_store_id, r.batch_id, r.item_id, -(r.base_qty + r.free_base_qty), 'purchase_return', r.unit_cost_base,
                           v_rev, 'purchase_invoice', p_invoice, r.id, 'void', p_by);
  end loop;
  update purchase_invoices set status = 'void', void_reason = btrim(p_reason), voided_by = p_by, voided_at = now(), void_posting_id = v_rev where id = p_invoice;
  if pi.po_id is not null then perform po_refresh_status(pi.po_id); end if;
  if exists (select 1 from purchase_returns where purchase_invoice_id = p_invoice) then raise exception 'HAS_RETURNS' using errcode = 'P0001'; end if;
  insert into audit_log (tenant_id, actor_kind, actor_id, session_level, action, target_type, target_id, outcome, reason)
  values (p_tenant, 'member', p_by, p_session_level, 'purchase.void', 'purchase_invoice', p_invoice::text, 'success', btrim(p_reason));
end $function$;

-- A cost correction moves value, not goods: it is left out of the received and other-out quantities.
create or replace function stock_report(p_tenant uuid, p_store uuid, p_from date, p_to date)
returns table (item_id uuid, item_code text, item text, unit text, opening_qty numeric, received_qty numeric, sold_qty numeric, other_out_qty numeric,
               closing_qty numeric, opening_value numeric, closing_value numeric, sold_cost numeric)
language sql stable
set search_path = pg_catalog, public
as $$
  with r as (select * from finance_range(p_tenant, p_from, p_to)),
  m as (
    select sm.item_id,
           sum(case when sm.occurred_at < r.t0 then sm.qty_base else 0 end) o_q,
           sum(case when sm.occurred_at < r.t0 then sm.qty_base * sm.unit_cost_base else 0 end) o_v,
           sum(case when sm.occurred_at >= r.t0 and sm.occurred_at < r.t1 and sm.qty_base > 0 and sm.kind <> 'sale_return' and sm.reason_code is distinct from 'price_correction' then sm.qty_base else 0 end) in_q,
           sum(case when sm.occurred_at >= r.t0 and sm.occurred_at < r.t1 and sm.kind in ('sale', 'sale_return') then -sm.qty_base else 0 end) sold_q,
           sum(case when sm.occurred_at >= r.t0 and sm.occurred_at < r.t1 and sm.kind in ('sale', 'sale_return') then -sm.qty_base * sm.unit_cost_base else 0 end) sold_v,
           sum(case when sm.occurred_at >= r.t0 and sm.occurred_at < r.t1 and sm.qty_base < 0 and sm.kind <> 'sale' and sm.reason_code is distinct from 'price_correction' then -sm.qty_base else 0 end) out_q,
           sum(case when sm.occurred_at < r.t1 then sm.qty_base else 0 end) c_q,
           sum(case when sm.occurred_at < r.t1 then sm.qty_base * sm.unit_cost_base else 0 end) c_v
      from stock_movements sm cross join r
     where sm.tenant_id = p_tenant and (p_store is null or sm.store_id = p_store) and sm.occurred_at < r.t1
     group by sm.item_id)
  select i.id, i.item_code, i.name, (select u.name from item_units u where u.item_id = i.id and u.is_base),
         round(m.o_q, 3), round(m.in_q, 3), round(m.sold_q, 3), round(m.out_q, 3), round(m.c_q, 3), round(m.o_v, 2), round(m.c_v, 2), round(m.sold_v, 2)
    from m join inventory_items i on i.id = m.item_id
   where m.o_q <> 0 or m.in_q <> 0 or m.sold_q <> 0 or m.out_q <> 0 or m.c_q <> 0
   order by i.name;
$$;

grant create on schema public to ledger_writer;
alter function edit_batch_prices(uuid, uuid, uuid, numeric, numeric, numeric, text, uuid, text, uuid) owner to ledger_writer;
revoke create on schema public from ledger_writer;
revoke all on function edit_batch_prices(uuid, uuid, uuid, numeric, numeric, numeric, text, uuid, text, uuid) from public, anon, authenticated;
grant execute on function edit_batch_prices(uuid, uuid, uuid, numeric, numeric, numeric, text, uuid, text, uuid) to service_role;
