// Lens powers as printed on the packet: SPH, CYL and (bifocal / progressive) ADD, in 0.25 steps.

export type Power = { sph: number; cyl: number; add: number | null };
export const MAX_POWERS = 600;
const LIMITS = { sph: [-30, 30], cyl: [-15, 15], add: [0.25, 6] } as const;
export type PowerField = keyof typeof LIMITS;

const onStep = (n: number, step = 0.25) => Math.abs(n / step - Math.round(n / step)) < 1e-6;
const clean = (n: number) => Math.round(n * 100) / 100 || 0;   // also turns -0 into 0

export function formatPower(n: number): string {
  const v = clean(n);
  return v === 0 ? "0.00" : `${v > 0 ? "+" : ""}${v.toFixed(2)}`;
}

/** A typed power ("-1.5", "+2", "Plano"), or null when it isn't one in 0.25 steps. */
export function parsePower(text: string): number | null {
  const s = text.trim().replace(/[−–]/g, "-");
  if (/^plano$/i.test(s)) return 0;
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(s)) return null;
  const n = clean(Number(s));
  return onStep(Number(s)) ? n : null;
}

export const inRange = (field: PowerField, n: number) => n >= LIMITS[field][0] && n <= LIMITS[field][1];
export const rangeText = (field: PowerField) => (field === "add" ? "+0.25 to +6.00" : `-${LIMITS[field][1]}.00 to +${LIMITS[field][1]}.00`);

export const powerLabel = (p: Power) => `${formatPower(p.sph)} / ${formatPower(p.cyl)}${p.add === null ? "" : ` Add ${formatPower(p.add)}`}`;
/** Same key = same lens power, however it was typed. */
export const powerKey = (p: Power) => powerLabel(p);

/** The power in a name typed before SPH and CYL had their own boxes; null when there is none. */
export function powerFromLabel(label: string): Power | null {
  const s = label.trim().replace(/[−–]/g, "-");
  if (/^plano\b/i.test(s)) return { sph: 0, cyl: 0, add: null };
  const m = /^([+-]?[\d.]+)(?:\s*\/\s*([+-]?[\d.]+))?(?:\s+add\s+([+-]?[\d.]+))?$/i.exec(s);
  if (!m) return null;
  const sph = parsePower(m[1]!), cyl = m[2] ? parsePower(m[2]) : 0, add = m[3] ? parsePower(m[3]) : null;
  if (sph === null || cyl === null || (m[3] && add === null)) return null;
  return { sph, cyl, add };
}

/** The power of a saved variant: its numbers, or what its older name says. */
export function variantPower(v: { variant_label: string; power_sph: number | null; power_cyl: number | null; power_add?: number | null }): Power | null {
  if (v.power_sph === null) return powerFromLabel(v.variant_label);
  return { sph: v.power_sph, cyl: v.power_cyl ?? 0, add: v.power_add ?? null };
}

export const comparePowers = (a: Power, b: Power) => b.sph - a.sph || b.cyl - a.cyl || (a.add ?? 0) - (b.add ?? 0);

type RangeInput = { sphFrom: string; sphTo: string; cylFrom: string; cylTo: string; addFrom: string; addTo: string; step: string };
/** Every SPH x CYL (x ADD) power in a range, both ends included, or what is wrong with it. */
export function powerRange(input: RangeInput): { ok: true; powers: Power[] } | { ok: false; error: string } {
  const step = Number(input.step);
  if (![0.25, 0.5, 1].includes(step)) return { ok: false, error: "Choose a step of 0.25, 0.50 or 1.00." };
  const axis = (field: PowerField, from: string, to: string): number[] | string => {
    const name = field.toUpperCase();
    const a = parsePower(from), b = parsePower(to);
    if (a === null || b === null) return `Enter ${name} from and to in 0.25 steps, e.g. ${field === "add" ? "+1.00 to +3.00" : "0.00 to -4.00"}.`;
    if (!inRange(field, a) || !inRange(field, b)) return `${name} must be ${rangeText(field)}.`;
    if (!onStep(b - a, step)) return `${name} ${formatPower(a)} to ${formatPower(b)} doesn't fit a step of ${step.toFixed(2)}. Change the step or the range.`;
    const n = Math.round(Math.abs(b - a) / step);
    return Array.from({ length: n + 1 }, (_, i) => clean(a + Math.sign(b - a) * i * step));
  };
  const sph = axis("sph", input.sphFrom, input.sphTo);
  if (typeof sph === "string") return { ok: false, error: sph };
  const cyl = axis("cyl", input.cylFrom, input.cylTo);
  if (typeof cyl === "string") return { ok: false, error: cyl };
  let add: (number | null)[] = [null];
  if (input.addFrom.trim() || input.addTo.trim()) {
    const r = axis("add", input.addFrom, input.addTo);
    if (typeof r === "string") return { ok: false, error: r };
    add = r;
  }
  const count = sph.length * cyl.length * add.length;
  if (count > MAX_POWERS) return { ok: false, error: `That is ${count} powers. A lens can hold ${MAX_POWERS} at most, so use a smaller range.` };
  return { ok: true, powers: add.flatMap((a) => sph.flatMap((s) => cyl.map((c) => ({ sph: s, cyl: c, add: a })))) };
}

type TypedPower = { sph: string; cyl: string; add: string };
/** Reads the typed rows of a lens: each power once, or which row is wrong and why. */
export function readPowers(rows: TypedPower[], withAdd: boolean): { ok: true; powers: Power[] } | { ok: false; error: string } {
  if (!rows.length) return { ok: false, error: "Add at least one power." };
  if (rows.length > MAX_POWERS) return { ok: false, error: `That is ${rows.length} powers. A lens can hold ${MAX_POWERS} at most.` };
  const seen = new Set<string>();
  const powers: Power[] = [];
  for (const [i, r] of rows.entries()) {
    const bad = (field: PowerField) => ({ ok: false as const, error: `Power ${i + 1}: ${field.toUpperCase()} must be ${rangeText(field)} in 0.25 steps.` });
    const sph = parsePower(r.sph), cyl = r.cyl.trim() ? parsePower(r.cyl) : 0, add = withAdd ? parsePower(r.add) : null;
    if (sph === null || !inRange("sph", sph)) return bad("sph");
    if (cyl === null || !inRange("cyl", cyl)) return bad("cyl");
    if (withAdd && (add === null || !inRange("add", add))) return bad("add");
    const p = { sph, cyl, add }, key = powerKey(p);
    if (seen.has(key)) return { ok: false, error: `${key} is in the list twice. Remove one of them.` };
    seen.add(key);
    powers.push(p);
  }
  return { ok: true, powers };
}
