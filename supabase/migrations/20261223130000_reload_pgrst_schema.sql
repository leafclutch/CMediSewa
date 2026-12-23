-- =============================================================================
-- 0073 RELOAD POSTGREST SCHEMA CACHE (self-hosted Supabase prod fix).
--  Self-hosted PostgREST caches table columns and RPCs; notify it to reload so
--  new columns (tenant_settings.stock_mode, inventory_items.track_expiry), new
--  tables (optical_products, optical_variant_details), and new RPCs
--  (save_optical_product, sync_stock_mode_stores) are visible immediately.
-- =============================================================================

notify pgrst, 'reload schema';
