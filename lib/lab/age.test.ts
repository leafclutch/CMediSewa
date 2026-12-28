import { test } from "node:test";
import assert from "node:assert/strict";
import { readAge } from "./age.ts";

const T = "2026-03-31";
test("years alone stay an age", () => {
  assert.deepEqual(readAge("24", "", "", T), { ok: true, age_years: 24, date_of_birth: null });
  assert.deepEqual(readAge("0", "", "", T), { ok: true, age_years: 0, date_of_birth: null });
});
test("months or days give a date of birth", () => {
  assert.deepEqual(readAge("", "1", "", T), { ok: true, age_years: null, date_of_birth: "2026-02-28" });
  assert.deepEqual(readAge("1", "3", "10", T), { ok: true, age_years: null, date_of_birth: "2024-12-21" });
  assert.deepEqual(readAge("", "", "5", "2026-01-03"), { ok: true, age_years: null, date_of_birth: "2025-12-29" });
});
test("empty, text and impossible ages are refused", () => {
  for (const a of [["", "", ""], ["2.5", "", ""], ["-1", "", ""], ["126", "", ""], ["2", "14", ""], ["", "", "400"]] as const) assert.equal(readAge(a[0], a[1], a[2], T).ok, false, a.join("/"));
});
