import { parsePower, type Power } from "./lens-power.ts";

// One search rule for every item list: each word must appear, in any order. Signed numbers are lens
// powers, read as SPH, CYL, ADD: "stellify -1.00 -1.50" or "-1.00/-1.50".

const SIGNED = /^[+\-−–]\d*\.?\d+$/;
const ZERO = /^(0|0\.0+|plano)$/i;

export function searchMatcher(q: string): (text: string, power: Power | null) => boolean {
  const words: string[] = [], numbers: string[] = [];
  const parts = q.trim().toLowerCase().split(/\s+/).flatMap((w) => {
    const bits = w.split("/").filter(Boolean);
    return bits.length > 0 && bits.every((b) => SIGNED.test(b) || ZERO.test(b)) ? bits : w === "/" ? [] : [w];
  }).filter(Boolean);
  const hasSigned = parts.some((x) => SIGNED.test(x));
  for (const x of parts) (SIGNED.test(x) || (hasSigned && ZERO.test(x)) ? numbers : words).push(x);
  const wanted = numbers.map(parsePower);

  return (text, power) => {
    const hay = text.toLowerCase();
    if (!words.every((w) => hay.includes(w))) return false;
    if (!numbers.length) return true;
    if (!power) return numbers.every((n) => hay.includes(n));
    const have = [power.sph, power.cyl, power.add];
    return wanted.length <= 3 && wanted.every((n, i) => n !== null && n === have[i]);
  };
}
