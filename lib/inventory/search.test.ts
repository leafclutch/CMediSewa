import { test } from "node:test";
import assert from "node:assert/strict";
import { searchMatcher } from "./search.ts";

const text = "Hoya Stellify 155S — -1.00 / -1.50 Single Vision Lens ITM-00012";
const p = { sph: -1, cyl: -1.5, add: null };
const hit = (q: string, t = text, power: typeof p | { sph: number; cyl: number; add: number } | null = p) => searchMatcher(q)(t, power);

test("words match in any order, two powers are SPH then CYL", () => {
  for (const q of ["", "stellify", "155s hoya", "stellify -1.00 -1.50", "-1.00/-1.50", "-1.00 / -1.50", "-1 -1.5 hoya", "-1.00"]) assert.equal(hit(q), true, q);
  for (const q of ["-1.50 -1.00", "-1.50", "-1.00 -0.50", "essilor -1.00", "-1.00 0.00"]) assert.equal(hit(q), false, q);
});

test("a plain 0.00 next to a power is a power; ADD is the third", () => {
  assert.equal(hit("-0.25 0.00", "Hoya", { sph: -0.25, cyl: 0, add: null } as typeof p), true);
  assert.equal(hit("+0.50 -1.25 +2.00", "Zeiss", { sph: 0.5, cyl: -1.25, add: 2 }), true);
  assert.equal(hit("+0.50 -1.25 +2.50", "Zeiss", { sph: 0.5, cyl: -1.25, add: 2 }), false);
});

test("an unsigned number is text (index, strength), and medicines still match as before", () => {
  assert.equal(hit("1.55", "Hoya Stellify 1.55"), true);
  assert.equal(hit("1.55", "Hoya Stellify 1.60"), false);
  assert.equal(hit("cital 500", "Citalon 500 Paracetamol", null), true);
  assert.equal(hit("vitamin b-12", "Vitamin B-12", null), true);
  assert.equal(hit("-10", "Oil -10 grade", null), true);
});
