-- =============================================================================
-- 0072 BACKFILL OPTIC STORES FOR EXISTING OPTICAL / BOTH TENANTS (D-165).
--  Migration 0071 added the trigger for future stock_mode changes; any tenant
--  already set to 'optical' or 'both' before 0071 also needs its Optic Store /
--  Optic Storage created now.
-- =============================================================================

do $$
declare r record;
begin
  for r in select tenant_id from tenant_settings where stock_mode in ('optical', 'both') loop
    perform sync_stock_mode_stores(r.tenant_id);
  end loop;
end $$;
