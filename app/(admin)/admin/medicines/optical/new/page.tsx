import { requireTenant } from "@/lib/auth/context";
import { masterLists } from "@/lib/inventory/data";
import { OpticalProductForm } from "@/components/inventory/optical-product-form";
import { PageHeader } from "@/components/ui/primitives";

export const metadata = { title: "Add glass / lens product" };
export const dynamic = "force-dynamic";

export default async function NewOpticalProduct() {
  const ctx = await requireTenant({ operation: "admin.area", permission: "manage_items", allowPendingTenant: true, next: "/admin/medicines/optical/new" });
  const lists = await masterLists(ctx.tenantId);
  return (
    <>
      <PageHeader title="Add glass / lens product" subtitle="Set the category, company, glasses or lens type, and its frame or power variants. Stock and prices are entered in Stock or Purchases." />
      <OpticalProductForm product={null} lists={lists} backHref={ctx.stockMode === "both" ? "/admin/medicines?view=optical" : "/admin/medicines"} />
    </>
  );
}
