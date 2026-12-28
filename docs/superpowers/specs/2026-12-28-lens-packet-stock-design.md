# Lens stock in the packet's format: design

Status: approved and built (2026-12-28, D-166). Extends D-164.

## Intent
The optical stock form in practice records one power (SPH). Real lens packets carry more. The owner
wants lenses stored the way the packet is printed. Reference packets (Hoya Stellify 155S):

    SL 155S SVV 72            T 1.60
    72 mm   -1.00   -1.50     210827 22A
    Single vision plastic lens · index 1.55 · anti-reflection coated · made by HOYA

## Goals
- Enter a lens straight from its packet, with SPH and CYL both visible.
- Create a full SPH × CYL range in one step.
- See and count lens stock as an SPH × CYL grid.

## Non-goals
- The customer slip (Axis, Vn, IPD, both eyes) and the Eyestar eye exam: reference only (owner).
- Changes to frames, accessories, medicines, billing or finance.
- A grid in the purchase bill (it keeps one line per lens, found by power).

## Approaches
1. **Stock only, in the packet's format: chosen by the owner.**
2. Stock plus a customer slip at the counter: not needed now.
3. Full eye exam: not needed now.

## Where each packet value goes
| Packet | Example | Stored on |
|---|---|---|
| Company, name | Hoya, Stellify 155S | product (already there) |
| Model code | SL155SV-H | product, new, optional |
| Lens type | Single vision / Bifocal / Progressive | product, new |
| Index | 1.55 (added to the choices; other values can be typed) | product, moved up from each power |
| Diameter | 72 mm | product, new |
| Coating | Anti-reflection | product, moved up from each power |
| SPH, CYL | -1.00, -1.50 | each power; both always shown |
| ADD | +2.00 | each power, new; only for Bifocal / Progressive |
| Thickness (T) | 1.60 | each power, new, optional, under Specs |
| Lot no. | 210827 22A | the existing "Track batch number & expiry" option; off by default |

## Screens
- **Lens form:** a "From the packet" block for the product values, then powers as columns
  SPH · CYL · (ADD) · Reorder at · Barcode. The name of each power is made automatically
  (`-1.00 / -1.50`, with `Add +2.00` when present) and is no longer typed.
- **Range generator** (replaces the SPH-only one): SPH from/to, CYL from/to, step; both ends included.
  It shows how many it will create first. CYL starts at 0.00 to 0.00, so a plain SPH range still works.
  For Bifocal / Progressive it also takes an ADD from/to.
  - Duplicates are found by the numbers (SPH, CYL, ADD), not the text, so Plano and 0.00 are one power.
  - A blank box, a value off the 0.25 steps, or a range the step doesn't land on is an error in words.
  - The limit counts existing and new powers together (600, today 80 per run but 120 saved).
  - The free-text prefix is removed, since names are now automatic. "Plano" stays as a shortcut.
- **Catalogue:** a lens product shows an SPH × CYL grid of quantities in place of the chips.
- **Opening stock:** loading a lens product shows the same grid to type quantities into, with one
  cost and MRP for all; empty cells are not posted. It scrolls sideways inside its box on phones.
- **Search** (stock, purchase bill, counter): words match in any order and a pair of numbers is read as
  SPH then CYL, so `stellify -1.00 -1.50` and `-1.00/-1.50` both find the lens. Today the whole text must
  match as one piece and the counter lists only 8 results, so one lens among 153 is hard to reach.

## Rules
- New lenses are counted in **pcs**, since the two eyes often need different powers. Pair can still
  be chosen. Products already stocked keep their unit, including powers added to them later; to count
  such a lens in pcs, add it as a new product.
- SPH and CYL are in 0.25 steps; an empty CYL is saved as 0.00.
- The same SPH / CYL / ADD cannot appear twice in a product (checked in the database).
- Limits never drop lines quietly: going over one is an error that says so. Per product 600 powers
  (today 120, extra dropped); opening stock 600 lines and purchase bill 200 lines (today both cut at
  200 and the rest is dropped). If 600 can't be saved safely inside the 8-second database limit, the
  number is lowered to what can.

## Large catalogues (found in the recheck, must be fixed first)
One lens can now be 153 items, and the shared loaders were built for small lists:
- `listItems` stops at the first 400 items by name, so later items would be missing from the counter,
  purchase bill, stock page and counts. This applies to medicines too.
- `listItems` and `listOpticalProducts` send every item id in one request. Tested on dev: 200 ids work,
  400 fail, so the page would show an error.
- Fix: load ids in groups of 150 and read long lists page by page, with no fixed cap on the catalogue.
  The other id-list reads these pages use get the same treatment.

## Existing data
Existing powers, stock and history are kept. A power saved without CYL is shown as 0.00 and gets the
new name when the product is next saved. Index and coating move up to the product when all of its
powers agree; if they differ, the values stay on the powers. Old bills keep their printed names.

## Technical outline
- One new migration: columns on `optical_products` and `optical_variant_details`, the move-up of
  index/coating, and a replaced `save_optical_product` (same signature and grants).
- Each power remains a real `inventory_items` row, so sales, purchases, returns and reports are untouched.
- One shared helper formats, parses and orders powers; one shared grid component serves both screens.

## Checks
DB tests (packet fields, duplicate powers, blank CYL, ADD, over-limit, old rows), unit tests for the
helper, a catalogue of 1,500+ items loading in full on the counter, purchase and stock pages, posture, typecheck, lint, build, and a headless Chrome pass that enters both reference
packets, at desktop width and 390 px.

## Left to the builder
Exact spacing and wording, within the app's current look.
