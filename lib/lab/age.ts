// Age as the lab writes it: years, months, days. Years alone stay an age (it grows with time);
// with months or days, the date of birth is worked out, so a baby's age stays right.

export type AgeResult = { ok: true; age_years: number | null; date_of_birth: string | null } | { ok: false; error: string };

export function readAge(years: string, months: string, days: string, today: string): AgeResult {
  const parts = [years, months, days].map((x) => String(x ?? "").trim());
  if (parts.every((p) => p === "")) return { ok: false, error: "Enter the patient's age." };
  if (parts.some((p) => p !== "" && !/^\d{1,3}$/.test(p))) return { ok: false, error: "Age is whole numbers only." };
  const [y, m, d] = parts.map(Number) as [number, number, number];
  if (y > 125) return { ok: false, error: "Years can be 0 to 125." };
  if (m > 11 && y > 0) return { ok: false, error: "Months can be 0 to 11 when years are given." };
  if (m > 36 || d > 365) return { ok: false, error: "Check the months and days." };
  if (m === 0 && d === 0) return { ok: true, age_years: y, date_of_birth: null };
  const [ty, tm, td] = today.split("-").map(Number) as [number, number, number];
  const total = ty * 12 + (tm - 1) - (y * 12 + m);
  const by = Math.floor(total / 12), bm = total % 12;
  const last = new Date(Date.UTC(by, bm + 1, 0)).getUTCDate();   // 31 March less one month is 28 February
  const born = new Date(Date.UTC(by, bm, Math.min(td, last)) - d * 86_400_000);
  return { ok: true, age_years: null, date_of_birth: born.toISOString().slice(0, 10) };
}
