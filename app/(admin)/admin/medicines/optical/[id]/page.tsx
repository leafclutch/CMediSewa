import { notFound } from "next/navigation";
import { requireTenant } from "@/lib/auth/context";
import { getOpticalProduct, masterLists } from "@/lib/inventory/data";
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
  return (
    <>
      <PageHeader title={[product.company, product.name].filter(Boolean).join(" ")}
        subtitle={`${product.category ?? "Uncategorised"} · ${product.product_kind === "glasses" ? "Glasses / Frame" : product.product_kind === "lens" ? "Lens" : "Accessory"} · ${product.variants.length} variant${product.variants.length === 1 ? "" : "s"}`} />
      <OpticalProductForm product={product} lists={lists} backHref={ctx.stockMode === "both" ? "/admin/medicines?view=optical" : "/admin/medicines"} />
    </>
  );
}
