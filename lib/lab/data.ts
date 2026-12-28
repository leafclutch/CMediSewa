import "server-only";
import { serviceClient } from "@/lib/supabase/service";
import { allPages, byIds } from "@/lib/supabase/read-all";
import { ageText } from "@/lib/desk/data";

// Read side of the lab (D-167). Every query is scoped by the tenant id from requireTenant().

export type LabTest = { id: string; name: string; price: number; outsourced: boolean; outsourceLab: string | null; active: boolean };
export type LabReferrer = { id: string; name: string; phone: string; organisation: string | null; address: string | null; email: string | null; note: string | null; active: boolean };
/** One of the clinic's own doctors (D-168): on the referral list without being added. */
export type LabDoctor = { id: string; name: string; specialty: string | null };
export type LabPlace = { id: string; kind: "centre" | "agent"; name: string; phone: string | null; active: boolean };
export type LabRow = {
  invoiceId: string; labNo: number; dayNo: number; at: string; patient: string; mrn: string; title: string | null; age: string; sex: string;
  referredBy: string; centre: string; tests: string[]; total: number; due: number; status: "issued" | "void"; invoiceNo: string;
};

export async function labTests(tenantId: string): Promise<LabTest[]> {
  const db = serviceClient();
  const r = await allPages<{ id: string; name: string; price_npr: number; is_outsourced: boolean; outsource_lab: string | null; is_active: boolean }>((from, to) =>
    db.from("lab_tests").select("id, name, price_npr, is_outsourced, outsource_lab, is_active").eq("tenant_id", tenantId).order("name").order("id").range(from, to), "lab tests");
  return r.map((x) => ({ id: x.id, name: x.name, price: Number(x.price_npr), outsourced: x.is_outsourced, outsourceLab: x.outsource_lab, active: x.is_active }));
}
export async function labReferrers(tenantId: string): Promise<LabReferrer[]> {
  const db = serviceClient();
  const r = await allPages<Omit<LabReferrer, "active"> & { is_active: boolean }>((from, to) =>
    db.from("lab_referrers").select("id, name, phone, organisation, address, email, note, is_active").eq("tenant_id", tenantId).order("name").order("id").range(from, to), "referrers");
  return r.map(({ is_active, ...x }) => ({ ...x, active: is_active }));
}
/** The clinic's own active doctors, straight from Doctors, so the list is never out of date. */
export async function labDoctors(tenantId: string): Promise<LabDoctor[]> {
  const db = serviceClient();
  const [docs, members] = await Promise.all([
    allPages<{ member_id: string; specialty: string | null }>((from, to) => db.from("doctor_profiles").select("member_id, specialty").eq("tenant_id", tenantId).order("member_id").range(from, to), "doctors"),
    allPages<{ id: string; display_name: string }>((from, to) => db.from("tenant_members").select("id, display_name").eq("tenant_id", tenantId).eq("is_active", true).is("deleted_at", null).order("id").range(from, to), "members"),
  ]);
  const name = new Map(members.map((m) => [m.id, m.display_name]));
  return docs.filter((d) => name.has(d.member_id)).map((d) => ({ id: d.member_id, name: name.get(d.member_id)!, specialty: d.specialty })).sort((a, b) => a.name.localeCompare(b.name));
}
export async function labPlaces(tenantId: string): Promise<LabPlace[]> {
  const db = serviceClient();
  const r = await allPages<Omit<LabPlace, "active"> & { is_active: boolean }>((from, to) =>
    db.from("lab_places").select("id, kind, name, phone, is_active").eq("tenant_id", tenantId).order("name").order("id").range(from, to), "lab places");
  return r.map(({ is_active, ...x }) => ({ ...x, active: is_active }));
}
export async function lastLabNo(tenantId: string): Promise<number | null> {
  const { data, error } = await serviceClient().from("lab_orders").select("lab_no").eq("tenant_id", tenantId).order("lab_no", { ascending: false }).limit(1).maybeSingle<{ lab_no: number }>();
  if (error) throw new Error(`last lab number: ${error.message}`);
  return data ? Number(data.lab_no) : null;
}

/** Every lab bill of one day, oldest first. */
export async function labDay(tenantId: string, date: string): Promise<LabRow[]> {
  const db = serviceClient();
  const orders = await allPages<{ invoice_id: string; lab_no: number; day_no: number; referrer_name: string; centre_name: string; created_at: string }>((from, to) =>
    db.from("lab_orders").select("invoice_id, lab_no, day_no, referrer_name, centre_name, created_at").eq("tenant_id", tenantId).eq("order_date", date).order("day_no").range(from, to), "lab orders");
  const ids = orders.map((o) => o.invoice_id);
  const [inv, lines, paid] = await Promise.all([
    byIds<{ id: string; invoice_no: string; patient_id: string; total: number; status: "issued" | "void" }>(ids, (part, from, to) =>
      db.from("invoices").select("id, invoice_no, patient_id, total, status").eq("tenant_id", tenantId).in("id", part).order("id").range(from, to), "lab bills"),
    byIds<{ invoice_id: string; line_no: number; description: string }>(ids, (part, from, to) =>
      db.from("invoice_lines").select("invoice_id, line_no, description").eq("tenant_id", tenantId).in("invoice_id", part).order("invoice_id").order("line_no").range(from, to), "lab bill lines"),
    byIds<{ id: string; invoice_id: string; amount: number }>(ids, (part, from, to) =>
      db.from("payment_allocations").select("id, invoice_id, amount").eq("tenant_id", tenantId).in("invoice_id", part).order("id").range(from, to), "lab payments"),
  ]);
  const patients = await byIds<{ id: string; mrn: string; title: string | null; full_name: string; sex: string; date_of_birth: string | null; age_years: number | null; created_at: string }>(
    [...new Set(inv.map((i) => i.patient_id))], (part, from, to) =>
      db.from("patients").select("id, mrn, title, full_name, sex, date_of_birth, age_years, created_at").eq("tenant_id", tenantId).in("id", part).order("id").range(from, to), "lab patients");
  const bill = new Map(inv.map((i) => [i.id, i])), pat = new Map(patients.map((p) => [p.id, p]));
  const tests = new Map<string, string[]>(), paidBy = new Map<string, number>();
  for (const l of lines) tests.set(l.invoice_id, [...(tests.get(l.invoice_id) ?? []), l.description]);
  for (const a of paid) paidBy.set(a.invoice_id, (paidBy.get(a.invoice_id) ?? 0) + Number(a.amount));
  return orders.map((o) => {
    const i = bill.get(o.invoice_id)!, p = pat.get(i.patient_id)!;
    return {
      invoiceId: i.id, invoiceNo: i.invoice_no, labNo: Number(o.lab_no), dayNo: o.day_no, at: o.created_at, patient: p.full_name, mrn: p.mrn, title: p.title,
      age: ageText(p.date_of_birth, p.age_years, p.created_at), sex: p.sex, referredBy: o.referrer_name, centre: o.centre_name, tests: tests.get(i.id) ?? [],
      total: Number(i.total), due: i.status === "void" ? 0 : Math.max(0, Math.round((Number(i.total) - (paidBy.get(i.id) ?? 0)) * 100) / 100), status: i.status,
    };
  });
}

export type LabOrderInfo = { labNo: number; dayNo: number; referredBy: string; centre: string; agent: string | null; onlineReport: boolean; history: string | null; remarks: string | null };
export async function labOrderOf(tenantId: string, invoiceId: string): Promise<LabOrderInfo | null> {
  const { data, error } = await serviceClient().from("lab_orders").select("lab_no, day_no, referrer_name, centre_name, agent_name, online_report, patient_history, remarks")
    .eq("tenant_id", tenantId).eq("invoice_id", invoiceId).maybeSingle();
  if (error) throw new Error(`lab order: ${error.message}`);
  return data ? { labNo: Number(data.lab_no), dayNo: data.day_no, referredBy: data.referrer_name, centre: data.centre_name, agent: data.agent_name, onlineReport: data.online_report, history: data.patient_history, remarks: data.remarks } : null;
}
