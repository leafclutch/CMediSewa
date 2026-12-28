// Complete reads through PostgREST. It returns at most 1000 rows per request (silently), and a
// request that names a few hundred ids fails outright, so long lists are read page by page and
// long id lists are split. Every query passed in must be ordered by a unique key.

export const PAGE_ROWS = 1000;
export const ID_GROUP = 150;
const PARALLEL = 6;

type Result = { data: unknown; error: { message: string } | null };

/** All rows of a query: `page(from, to)` applies `.range(from, to)`. */
export async function allPages<T>(page: (from: number, to: number) => PromiseLike<Result>, what: string): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE_ROWS) {
    const { data, error } = await page(from, from + PAGE_ROWS - 1);
    if (error) throw new Error(`${what}: ${error.message}`);
    const got = (data ?? []) as T[];
    for (const row of got) out.push(row);
    if (got.length < PAGE_ROWS) return out;
  }
}

/** All rows for a list of ids, asked for in groups. */
export async function byIds<T>(ids: string[], page: (part: string[], from: number, to: number) => PromiseLike<Result>, what: string): Promise<T[]> {
  const unique = [...new Set(ids)];
  const parts: string[][] = [];
  for (let i = 0; i < unique.length; i += ID_GROUP) parts.push(unique.slice(i, i + ID_GROUP));
  const out: T[] = [];
  for (let i = 0; i < parts.length; i += PARALLEL) {
    const got = await Promise.all(parts.slice(i, i + PARALLEL).map((part) => allPages<T>((from, to) => page(part, from, to), what)));
    for (const rows of got) for (const row of rows) out.push(row);
  }
  return out;
}
