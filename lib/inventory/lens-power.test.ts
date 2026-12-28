import { test } from "node:test";
import assert from "node:assert/strict";
import { formatPower, parsePower, powerFromLabel, powerKey, powerLabel, powerRange, readPowers, comparePowers } from "./lens-power.ts";

test("powers are written as the packet prints them", () => {
  assert.equal(formatPower(-1), "-1.00");
  assert.equal(formatPower(0.5), "+0.50");
  assert.equal(formatPower(-0), "0.00");
  assert.equal(powerLabel({ sph: -1, cyl: -1.5, add: null }), "-1.00 / -1.50");
  assert.equal(powerLabel({ sph: -0.25, cyl: 0, add: null }), "-0.25 / 0.00");
  assert.equal(powerLabel({ sph: 0.5, cyl: -1.25, add: 2 }), "+0.50 / -1.25 Add +2.00");
});

test("typed powers: signs, Plano and the packet's -0.00 are read; nonsense is refused", () => {
  assert.equal(parsePower("-1.5"), -1.5);
  assert.equal(parsePower(" +2 "), 2);
  assert.equal(parsePower("−0.75"), -0.75);           // typographic minus
  assert.equal(Object.is(parsePower("-0.00"), 0), true);
  assert.equal(parsePower("Plano"), 0);
  for (const bad of ["", "abc", "1.2.3", "-0.30"]) assert.equal(parsePower(bad), null, bad);
});

test("the same power written differently has one key", () => {
  assert.equal(powerKey({ sph: parsePower("-1")!, cyl: 0, add: null }), powerKey({ sph: parsePower("-1.00")!, cyl: parsePower("-0.00")!, add: null }));
  assert.notEqual(powerKey({ sph: -1, cyl: 0, add: null }), powerKey({ sph: -1, cyl: 0, add: 1 }));
});

test("older lenses: the power is read from the typed name, or left for the person to fill", () => {
  assert.deepEqual(powerFromLabel("-1.50"), { sph: -1.5, cyl: 0, add: null });
  assert.deepEqual(powerFromLabel("Plano (0.00)"), { sph: 0, cyl: 0, add: null });
  assert.deepEqual(powerFromLabel("-1.00 / -0.50"), { sph: -1, cyl: -0.5, add: null });
  assert.deepEqual(powerFromLabel("+0.50 / -1.25 Add +2.00"), { sph: 0.5, cyl: -1.25, add: 2 });
  assert.equal(powerFromLabel("Blue tint"), null);
});

const range = (p: Partial<Parameters<typeof powerRange>[0]>) => powerRange({ sphFrom: "0", sphTo: "0", cylFrom: "0", cylTo: "0", addFrom: "", addTo: "", step: "0.25", ...p });
test("range generator: SPH x CYL, both ends included", () => {
  const r = range({ sphTo: "-4.00", cylTo: "-2.00" });
  assert.ok(r.ok);
  assert.equal(r.powers.length, 153);
  assert.ok(r.powers.some((p) => p.sph === -1 && p.cyl === -1.5));
  assert.ok(r.powers.some((p) => p.sph === -4 && p.cyl === -2));
  const plain = range({ sphFrom: "-0.25", sphTo: "-4.00" });
  assert.ok(plain.ok);
  assert.equal(plain.powers.length, 16);
  const add = range({ sphTo: "-1", addFrom: "+1.00", addTo: "+3.00" });
  assert.ok(add.ok);
  assert.equal(add.powers.length, 5 * 9);
});

test("range generator: every slip is named instead of guessed", () => {
  const error = (p: Parameters<typeof range>[0]) => { const r = range(p); return r.ok ? "" : r.error; };
  assert.match(error({ sphFrom: "" }), /SPH/);
  assert.match(error({ sphFrom: "-0.30", sphTo: "-1" }), /0\.25/);
  assert.match(error({ sphFrom: "-0.25", sphTo: "-4.00", step: "0.50" }), /step/i);
  assert.match(error({ sphTo: "-31" }), /30/);
  assert.match(error({ cylTo: "-16" }), /15/);
  assert.match(error({ addFrom: "0", addTo: "2" }), /ADD/);
  assert.match(error({ sphFrom: "-30", sphTo: "30", cylTo: "-6" }), /600/);
});

test("powers sort like a tray: plus to minus, then CYL, then ADD", () => {
  const s = [{ sph: -1, cyl: -0.5, add: null }, { sph: 0.5, cyl: 0, add: null }, { sph: -1, cyl: 0, add: null }].sort(comparePowers);
  assert.deepEqual(s.map(powerLabel), ["+0.50 / 0.00", "-1.00 / 0.00", "-1.00 / -0.50"]);
});

test("typed rows: blank CYL is 0.00, slips name the row, the same power twice is refused", () => {
  const row = (sph: string, cyl = "", add = "") => ({ sph, cyl, add });
  const ok = readPowers([row("-0.25"), row("-1", "-1.5")], false);
  assert.ok(ok.ok);
  assert.deepEqual(ok.powers.map(powerLabel), ["-0.25 / 0.00", "-1.00 / -1.50"]);
  const error = (rows: ReturnType<typeof row>[], add = false) => { const r = readPowers(rows, add); return r.ok ? "" : r.error; };
  assert.match(error([row("-1"), row("")]), /Power 2: SPH/);
  assert.match(error([row("-1", "-0.3")]), /Power 1: CYL/);
  assert.match(error([row("-1")], true), /Power 1: ADD/);
  assert.match(error([row("Plano"), row("0", "-0.00")]), /0\.00 \/ 0\.00 is in the list twice/);
});
