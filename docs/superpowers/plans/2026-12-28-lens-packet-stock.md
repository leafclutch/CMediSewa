# Lens Stock in the Packet's Format: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Store lenses the way the packet is printed (SPH and CYL per power, the rest per product), on top of loaders that handle large catalogues.

**Architecture:** Shared readers page through whole tables and split long id lists, and every inventory loader uses them. Two pure helpers (lens powers, search) are shared by forms, actions and pages. One migration adds the packet fields; each power stays an ordinary `inventory_items` row.

**Tech Stack:** Next.js 16, React 19, Supabase (PostgREST) + Postgres, node:test.

**Spec:** `docs/superpowers/specs/2026-12-28-lens-packet-stock-design.md`

## Global Constraints
- The owner commits: no task commits; the build ends with a commit guide. No Claude/Co-Authored-By lines.
- PostgREST returns at most 1000 rows; ids go in groups of 150.
- SPH −30…+30, CYL −15…+15, ADD 0.25…6.00, all in 0.25 steps; empty CYL = 0.00.
- 600 powers per product, 600 opening stock lines, 200 purchase lines; over the limit is an error in words.
- New lenses count in `pcs`; a stocked product keeps its unit. Axis, Vn and IPD are not stored.
- Frames, accessories, medicines, billing and finance behave as before.

## Review Focus
1. Lens saved earlier with only a typed label (no SPH number): read the power from the label; if unreadable, ask for it (Task 2 test).
2. Clinic with 1,500+ items: nothing missing on counter, purchases, stock (Task 1 test, Task 5 browser check).
3. `1.55` in a search is the index, not a power; `-1.00` is a power (Task 2 test).
4. Lens with expiry tracking (contact lenses) in opening stock: keeps the line form with batch and expiry, not the grid (Task 5 browser check).
5. Same power typed twice in different ways (`-1` and `-1.00`, Plano and 0): refused (Tasks 2 and 3 tests).

---

### Task 1: Item list fix
**Files:** Create `lib/supabase/read-all.ts`, `lib/supabase/read-all.test.ts`. Modify `lib/inventory/data.ts`, `lib/inventory/recalls.ts`, `lib/pharmacy/data.ts`, `lib/purchasing/data.ts`, `app/(admin)/admin/stock/reorder/page.tsx`, `app/actions/inventory.ts`, `app/actions/purchasing.ts`.

**Produces:**
- `allPages<T>(page: (from: number, to: number) => PromiseLike<Result>, what: string): Promise<T[]>`
- `byIds<T>(ids: string[], page: (part: string[], from: number, to: number) => PromiseLike<Result>, what: string): Promise<T[]>`

- [x] Tests: 2,500 rows come back complete and in order; exactly 1,000 rows stop correctly; 400 ids go out in groups of ≤150 without duplicates; no ids makes no request; an error throws with its label.
- [x] Implement, then move the loaders over. Every paged query orders by a unique key.
- [x] `listItems` loses its 400 cap; opening stock and purchases return an error instead of cutting lines.
- [x] Check against dev with 1,600 temporary items in a throwaway clinic, then remove it.

### Task 2: Power and search helpers
**Files:** Create `lib/inventory/lens-power.ts`, `lib/inventory/search.ts` and a test for each. Modify `lib/inventory/data.ts`, `components/pharmacy/counter.tsx`, the stock pages.

**Produces:**
- `type Power = { sph: number; cyl: number; add: number | null }`
- `formatPower(n)`, `parsePower(text): number | null`, `powerLabel(p)`, `powerKey(p)`, `powerFromLabel(label): Power | null`
- `powerRange({ sphFrom, sphTo, cylFrom, cylTo, addFrom, addTo, step }): { ok: true; powers: Power[] } | { ok: false; error: string }`
- `searchMatcher(q): (text: string, power: Power | null) => boolean`

- [x] Tests: `-1.00 / -1.50`, `Add +2.00`; SPH 0 to −4 × CYL 0 to −2 = 153; blank, off-step and non-landing ranges are errors; `stellify -1.00 -1.50` and `-1.00/-1.50` match; `1.55` is text.
- [x] Implement and use in every item search.

### Task 3: Migration 0074 and save
**Files:** Create `supabase/migrations/20261228100000_lens_packet.sql`. Modify `app/actions/inventory.ts`, `lib/inventory/data.ts`, `tests/db/optical-stock.test.mjs`.

**Produces:** `optical_products.lens_design | lens_index | diameter_mm | lens_coating | model_code`; `optical_variant_details.power_add | thickness_mm`; same signature for `save_optical_product`.

- [x] DB tests: both reference packets round-trip; blank CYL saves 0; same numbers under different labels → `DUPLICATE_VARIANT`; 601 → `TOO_MANY_VARIANTS`; 600 save and 600 opening lines each finish under 8 s.
- [x] Write the migration, apply to dev, pass tests and posture.

### Task 4: Lens form and generator
**Files:** Create `components/inventory/lens-powers.tsx`. Modify `components/inventory/optical-product-form.tsx`.

- [x] "From the packet" block; SPH · CYL · (ADD) · Reorder at · Barcode rows; thickness under Specs; generator with live count.

### Task 5: Grids, checks, notes
**Files:** Create `components/inventory/power-grid.tsx`. Modify the catalogue page, `opening-stock-form.tsx`, `docs/guides/setup-and-user-guide.md`, `memory-bank/current-task.md`, `memory-bank/decisions.md` (D-166).

- [x] Quantity grid in the catalogue; typing grid in opening stock.
- [x] Unit, DB, posture, typecheck, lint, build; headless Chrome with both packets at desktop and 390 px, and a large catalogue.
- [x] Update the notes; hand over the commit guide.
