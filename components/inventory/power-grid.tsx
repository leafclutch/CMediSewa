import { Fragment, type ReactNode } from "react";
import { formatPower, type Power } from "@/lib/inventory/lens-power";
import { cn } from "@/lib/cn";

export type PowerCell = { id: string; power: Power; content: ReactNode };

/** Lens powers as a tray: SPH down, CYL across, one table per ADD. Scrolls inside its own box. */
export function PowerGrid({ cells, className }: { cells: PowerCell[]; className?: string }) {
  const adds = [...new Set(cells.map((c) => c.power.add))].sort((a, b) => (a ?? 0) - (b ?? 0));
  return (
    <div className={cn("max-h-96 max-w-full overflow-auto rounded-control border border-line bg-surface", className)}>
      {adds.map((add) => {
        const here = cells.filter((c) => c.power.add === add);
        const cyls = [...new Set(here.map((c) => c.power.cyl))].sort((a, b) => b - a);
        const sphs = [...new Set(here.map((c) => c.power.sph))].sort((a, b) => b - a);
        const at = new Map(here.map((c) => [`${c.power.sph}|${c.power.cyl}`, c]));
        return (
          <Fragment key={String(add)}>
            {add !== null ? <p className="sticky left-0 px-2 pt-2 text-xs font-semibold text-ink-soft">ADD {formatPower(add)}</p> : null}
            <table className="border-separate border-spacing-0 text-sm tabular-nums">
              <thead>
                <tr>
                  <th className="sticky left-0 top-0 z-20 border-b border-r border-line bg-sunken px-2 py-1.5 text-left text-xs font-medium text-ink-soft">SPH \ CYL</th>
                  {cyls.map((c) => <th key={c} scope="col" className="sticky top-0 z-10 border-b border-line bg-sunken px-2 py-1.5 text-center text-xs font-medium text-ink-soft">{formatPower(c)}</th>)}
                </tr>
              </thead>
              <tbody>
                {sphs.map((s) => (
                  <tr key={s}>
                    <th scope="row" className="sticky left-0 z-10 border-r border-line bg-sunken px-2 py-1 text-right text-xs font-medium text-ink-soft">{formatPower(s)}</th>
                    {cyls.map((c) => {
                      const cell = at.get(`${s}|${c}`);
                      return <td key={c} className="px-1 py-0.5 text-center">{cell ? <Fragment key={cell.id}>{cell.content}</Fragment> : <span aria-hidden className="text-ink-faint">·</span>}</td>;
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </Fragment>
        );
      })}
    </div>
  );
}
