import { notFound } from "next/navigation";
import { requireTenant } from "@/lib/auth/context";
import { deleteBlocks, getOpticalProduct, masterLists } from "@/lib/inventory/data";
import { DeleteItemPanel } from "@/components/inventory/delete-item";
import { OpticalProductForm } from "@/components/inventory/optical-product-form";
import { PageHeader } from "@/components/ui/primitives";

export const metadata = { title: "Edit glass / lens product" };
export const dynamic = "force-dynamic";

export default async function EditOpticalProduct({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await requireTenant({ operation: "admin.area", permission: "manage_items", allowPendingTenant: true, next: `/admin/medicines/optical/${id}` });
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const [product, lists] = await Promise.all([getOpticalProduct(ctx.tenantId, id), masterLists(ctx.tenantId)]);
  if (!product) notFound();
  const itemIds = product.variants.map((v) => v.item_id);
  const blocks = Object.values(await deleteBlocks(ctx.tenantId, itemIds));
  const block = (["purchases", "sales", "busy"] as const).find((b) => blocks.includes(b)) ?? null;
  const backHref = ctx.stockMode === "both" ? "/admin/medicines?view=optical" : "/admin/medicines";
  return (
    <>
      <PageHeader title={[product.company, product.name].filter(Boolean).join(" ")}
        subtitle={`${product.category ?? "Uncategorised"} · ${product.product_kind === "glasses" ? "Glasses / Frame" : product.product_kind === "lens" ? "Lens" : "Accessory"} · ${product.variants.length} variant${product.variants.length === 1 ? "" : "s"}`} />
      <OpticalProductForm product={product} lists={lists} backHref={backHref} />
      {itemIds.length ? <DeleteItemPanel itemIds={itemIds} name={[product.company, product.name].filter(Boolean).join(" ")} block={block} after={backHref}
        inStock={product.totalOnHand > 0 ? `${product.totalOnHand} ${product.default_unit_name}` : null} /> : null}
    </>
  );
}
