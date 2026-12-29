"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { deleteItems } from "@/app/actions/inventory";
import type { DeleteBlock } from "@/lib/inventory/data";
import { Button, Panel } from "@/components/ui/primitives";

const WHY: Record<DeleteBlock, string> = {
  purchases: "This has purchase history, so it can't be deleted. Untick In use above to stop selling and ordering it.",
  sales: "This has been sold, prescribed or recalled, so it can't be deleted. Untick In use above to stop selling and ordering it.",
  busy: "This is on hold for a customer, in an open transfer or in an open stock count. Finish that first, then delete it.",
};

function useDelete(itemIds: string[], name: string, inStock: string | null, after?: string) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const run = () => {
    const stock = inStock ? ` The ${inStock} in stock will be taken out of every store and out of the accounts.` : "";
    if (!window.confirm(`Delete ${name}?${stock} This can't be undone.`)) return;
    setError(null);
    start(async () => {
      const r = await deleteItems(itemIds);
      if (!r.ok) { setError(r.error); return; }
      if (after) router.push(after);
      router.refresh();
    });
  };
  return { error, pending, run };
}

/** Delete link in a stock row; shown only for items with nothing bought or sold. */
export function DeleteItemLink({ itemId, name, inStock }: { itemId: string; name: string; inStock: string | null }) {
  const { error, pending, run } = useDelete([itemId], name, inStock);
  return (
    <div className="mt-1 text-right text-sm">
      <button type="button" disabled={pending} onClick={run} aria-label={`Delete ${name}`} className="text-alert hover:underline disabled:opacity-50">{pending ? "Deleting…" : "Delete item"}</button>
      {error ? <p role="alert" className="mt-1 text-alert">{error}</p> : null}
    </div>
  );
}

/** Delete section on an item's or a product's own page; says why when it can't be deleted. */
export function DeleteItemPanel({ itemIds, name, inStock, block, after }: { itemIds: string[]; name: string; inStock: string | null; block: DeleteBlock | null; after: string }) {
  const { error, pending, run } = useDelete(itemIds, name, inStock, after);
  return (
    <div className="mt-6">
      <Panel title="Delete">
        {block ? <p className="text-sm text-ink-soft">{WHY[block]}</p> : (
          <>
            <p className="mb-3 text-sm text-ink-soft">For something added by mistake. It has never been bought or sold, so it can be deleted.</p>
            <Button type="button" tone="danger" disabled={pending} onClick={run}>{pending ? "Deleting…" : `Delete ${name}`}</Button>
          </>
        )}
        {error ? <p role="alert" className="mt-3 rounded-control bg-alert-tint px-3 py-2 text-sm text-alert">{error}</p> : null}
      </Panel>
    </div>
  );
}
