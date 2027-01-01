// Expiry dates: shown and checked in one place (D-173). A year typed as "202027" was saved once and crashed the Stock page.

/** "Dec 2027" (or "29 Dec 2027" with `day`). A date that can't be read is shown as it is, so one bad lot never breaks a page. */
export function expiryText(d: string | null, none = "", day = false): string {
  if (!d) return none;
  const t = new Date(`${d}T00:00:00Z`);
  if (Number.isNaN(t.getTime())) return `${d} (check this date)`;
  return new Intl.DateTimeFormat("en-GB", { ...(day ? { day: "numeric" } : {}), month: "short", year: "numeric", timeZone: "UTC" }).format(t);
}

/** Widest expiry a date box accepts; also keeps the browser to a 4-digit year. */
export const EXPIRY_MAX = "2099-12-31";
const YEARS_AHEAD = 20; // a real expiry is nearer than this; a Nepali (BS) year is about 57 ahead

/** What is wrong with the first bad expiry in these lines, or null. Blank is allowed here; the database says where one is required. */
export function expiryProblem(lines: { expiry_date?: string | null }[], thisYear = new Date().getUTCFullYear()): string | null {
  for (const [i, l] of lines.entries()) {
    const d = String(l.expiry_date ?? "").trim();
    if (!d) continue;
    const t = /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(`${d}T00:00:00Z`) : null;
    const real = t && !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d;
    const year = Number(d.slice(0, 4));
    if (!real || year < 2000 || year > thisYear + YEARS_AHEAD) return `Line ${i + 1}: the expiry date ${d.slice(0, 20)} looks wrong. Check the year (AD, e.g. ${thisYear + 1}).`;
  }
  return null;
}
