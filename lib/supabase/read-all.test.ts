import { test } from "node:test";
import assert from "node:assert/strict";
import { allPages, byIds, ID_GROUP } from "./read-all.ts";

const table = (n: number) => Array.from({ length: n }, (_, i) => i);
const server = (all: number[], calls: number[]) => async (from: number, to: number) => {
  calls.push(from);
  return { data: all.slice(from, Math.min(to + 1, from + 1000)), error: null };
};

test("allPages reads past the 1000-row limit, complete and in order", async () => {
  const calls: number[] = [];
  assert.deepEqual(await allPages<number>(server(table(2500), calls), "items"), table(2500));
  assert.deepEqual(calls, [0, 1000, 2000]);
  assert.equal((await allPages<number>(server(table(1000), []), "items")).length, 1000);
  assert.deepEqual(await allPages<number>(server([], []), "items"), []);
});

test("byIds splits long id lists, asks for each id once, and skips empty lists", async () => {
  const ids = table(400).map(String);
  const sizes: number[] = [];
  const got = await byIds<string>([...ids, "0", "1"], async (part, from) => {
    if (from === 0) sizes.push(part.length);
    return { data: part.slice(from), error: null };
  }, "units");
  assert.deepEqual(got, ids);
  assert.ok(sizes.every((s) => s <= ID_GROUP));
  let asked = false;
  assert.deepEqual(await byIds([], async () => { asked = true; return { data: [], error: null }; }, "units"), []);
  assert.equal(asked, false);
});

test("a failed read throws with its label instead of returning a short list", async () => {
  await assert.rejects(allPages(async () => ({ data: null, error: { message: "boom" } }), "lots"), /lots: boom/);
});
