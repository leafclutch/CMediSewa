import test from "node:test";
import assert from "node:assert/strict";
import { expiryProblem, expiryText } from "./expiry.ts";

test("expiry text, and a broken date is shown instead of crashing", () => {
  assert.equal(expiryText("2027-12-29"), "Dec 2027");
  assert.equal(expiryText("2027-12-29", "", true), "29 Dec 2027");
  assert.equal(expiryText(null, "no expiry"), "no expiry");
  assert.equal(expiryText("202027-12-29"), "202027-12-29 (check this date)");
});

test("expiry check", () => {
  const bad = (d: string) => expiryProblem([{ expiry_date: "2028-01-31" }, { expiry_date: d }], 2027);
  for (const d of ["", "2027-12-29", "2026-01-01", "2047-01-01", "2028-02-29"]) assert.equal(bad(d), null, d);
  for (const d of ["202027-12-29", "2084-09-15", "0027-12-29", "2027-02-30", "29/12/2027"]) assert.match(bad(d)!, /^Line 2: /, d);
});
