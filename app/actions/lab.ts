"use server";

import { revalidatePath } from "next/cache";
import { requireTenant, type TenantContext } from "@/lib/auth/context";
import { serviceClient } from "@/lib/supabase/service";
import { audit } from "@/lib/audit";
import { todayIn, toLite, type PatientLite } from "@/lib/desk/data";
import { normalizePhone, phoneProblem } from "@/lib/phone";
import { readAge } from "@/lib/lab/age";

// Lab actions (D-167). The database re-checks the permission, the rates, the discount, the
// payment and the clinic's rule on dues; rates always come from the lab's own list.

type Fail = { ok: false; error: string };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const ERRORS: [RegExp, string][] = [
  [/NO_TESTS/, "Add at least one test."],
  [/TOO_MANY_TESTS/, "One bill can hold up to 60 tests."],
  [/TEST_TWICE/, "The same test is on the bill twice."],
  [/TEST_NOT_FOUND/, "One of those tests isn't in use any more. Reload the page."],
  [/REFERRER_NOT_FOUND/, "That referrer isn't in use any more. Choose another."],
  [/PLACE_NOT_FOUND/, "That collection centre or agent isn't in use any more."],
  [/PATIENT_NOT_FOUND/, "That patient wasn't found."],
  [/BAD_DISCOUNT/, "The discount can't be more than the total."],
  [/DISCOUNT_NEEDS_APPROVAL/, "That discount is above what you can give. Ask someone who can approve discounts."],
  [/OVERPAYMENT/, "The amount received is more than the bill."],
  [/PAYMENT_REQUIRED/, "Take the full amount: this clinic doesn't allow dues. An admin can allow them in Settings."],
  [/CREDIT_LIMIT/, "This balance is over the clinic's due limit per patient. Take more now, or ask an admin to raise the limit in Settings."],
  [/NO_BILLING_PROFILE/, "The clinic has no bill header yet. An admin must set it in Settings."],
  [/TENANT_NOT_ACTIVE/, "The clinic isn't live yet."],
  [/NO_PERMISSION/, "You don't have permission for this. Ask the clinic admin."],
  [/lab_tests_name/, "There is already a test with that name."],
  [/lab_referrers_one/, "That name and number are already in the referral list."],
  [/lab_places_one/, "That name is already in the list."],
  [/phone_check/, "Enter a valid phone number."],
  [/email_check/, "Enter a valid email address."],
  [/check constraint/, "Some details are out of range. Check and try again."],
];
function friendly(e: { message?: string; code?: string } | null): string {
  const text = `${e?.code ?? ""} ${e?.message ?? ""}`;
  for (const [re, msg] of ERRORS) if (re.test(text)) return msg;
  console.error("[lab action]", e?.code, e?.message);
  return "Something went wrong. Nothing was changed.";
}
const lab = (permission: "manage_lab_orders" | "manage_lab_tests") => requireTenant({ operation: "front_desk.operate", permission, next: "/employee/lab" });
const s = (v: unknown, max: number) => String(v ?? "").trim().replace(/\s+/g, " ").slice(0, max);
const log = (ctx: TenantContext, action: string, targetType: string, targetId: string, detail: Record<string, string | number | boolean | null>) =>
  audit({ tenantId: ctx.tenantId, actorKind: "member", actorId: ctx.memberId, sessionLevel: ctx.level, action, targetType, targetId, detail });

// ── billing ──────────────────────────────────────────────────────────────────
export async function findLabPatients(q: string): Promise<PatientLite[]> {
  const ctx = await lab("manage_lab_orders");
  const query = normalizePhone(q).slice(0, 60);
  if (query.length < 2) return [];
  const { data, error } = await serviceClient().rpc("search_patients", { p_tenant: ctx.tenantId, p_q: query, p_limit: 12 });
  if (error) throw new Error(friendly(error));
  return (data ?? []).map(toLite);
}

export type LabBillInput = {
  idempotencyKey: string; patientId: string | null;
  patient: { title: string; first: string; last: string; sex: string; years: string; months: string; days: string; phone: string; email: string; address: string; nationalId: string };
  /** A referrer's id, "doctor:" and the id of one of our own doctors, or "self" when nobody referred the patient. */
  referrer: string; centreId: string; agentId: string; onlineReport: boolean; history: string; remarks: string;
  tests: string[]; /** The total on screen, so a rate changed meanwhile is noticed. */ total: number; discount: number; received: number; mode: string;
};
export async function createLabBill(input: LabBillInput): Promise<{ ok: true; id: string; no: string; labNo: number; due: number } | Fail> {
  const ctx = await lab("manage_lab_orders");
  if (!UUID.test(input.idempotencyKey ?? "")) return { ok: false, error: "Refresh the page and try again." };
  if (input.patientId && !UUID.test(input.patientId)) return { ok: false, error: "That patient wasn't found." };
  const p = input.patient, phone = normalizePhone(p.phone), bad = phoneProblem(phone);
  if (bad) return { ok: false, error: bad };
  const email = s(p.email, 120).toLowerCase(), nationalId = s(p.nationalId, 40);
  if (email && !EMAIL.test(email)) return { ok: false, error: "Enter a valid email address." };
  if (nationalId && nationalId.length < 3) return { ok: false, error: "That national ID is too short." };
  const details: Record<string, string | number | null> = { title: s(p.title, 12), phone, email, address: s(p.address, 200), national_id: nationalId };
  if (!input.patientId) {
    const first = s(p.first, 60);
    if (!details.title) return { ok: false, error: "Choose the title (Mr., Mrs., …)." };
    if (!first) return { ok: false, error: "Enter the patient's first name." };
    if (!["male", "female", "other"].includes(p.sex)) return { ok: false, error: "Choose the patient's sex." };
    const age = readAge(p.years, p.months, p.days, todayIn());
    if (!age.ok) return age;
    details.full_name = `${first} ${s(p.last, 59)}`.trim();
    if (String(details.full_name).length < 2) return { ok: false, error: "Enter the patient's full name." };
    details.sex = p.sex; details.age_years = age.age_years; details.date_of_birth = age.date_of_birth;
  }
  const own = String(input.referrer ?? "").startsWith("doctor:"), refId = own ? input.referrer.slice(7) : input.referrer;
  if (refId !== "self" && !UUID.test(refId ?? "")) return { ok: false, error: "Choose who referred the patient, or Self." };
  for (const id of [input.centreId, input.agentId]) if (id && !UUID.test(id)) return { ok: false, error: "Choose the collection centre and agent from the list." };
  const tests = Array.isArray(input.tests) ? input.tests : [];
  if (!tests.length) return { ok: false, error: "Add at least one test." };
  if (tests.some((t) => !UUID.test(t))) return { ok: false, error: "One of the tests isn't valid. Reload the page." };
  const discount = Number(input.discount), received = Number(input.received);
  if (!Number.isFinite(discount) || discount < 0) return { ok: false, error: "Enter the discount as a number." };
  if (!Number.isFinite(received) || received < 0) return { ok: false, error: "Enter the amount received as a number." };
  const cash = input.mode === "cash";
  const { data: rates, error: ratesError } = await serviceClient().from("lab_tests").select("price_npr").eq("tenant_id", ctx.tenantId).in("id", tests.slice(0, 60));
  if (ratesError) return { ok: false, error: friendly(ratesError) };
  const now = (rates as { price_npr: number }[]).reduce((a, r) => a + Number(r.price_npr), 0);
  if (tests.length <= 60 && rates.length === tests.length && Math.abs(now - Number(input.total)) > 0.005) return { ok: false, error: "A test's rate has changed since this page was opened. Reload the page to bill at the new rate." };
  const { data, error } = await serviceClient().rpc("issue_lab_bill", {
    p_tenant: ctx.tenantId, p_idempotency_key: input.idempotencyKey, p_patient: input.patientId, p_details: details,
    p_case: { referrer_id: own || refId === "self" ? null : refId, referrer_member_id: own ? refId : null, centre_id: input.centreId || null, agent_id: input.agentId || null,
      online_report: input.onlineReport === true, patient_history: String(input.history ?? "").trim().slice(0, 1000), remarks: s(input.remarks, 300) },
    p_tests: tests, p_discount: discount, p_cash: cash ? received : 0, p_online: cash ? 0 : received, p_channel: cash ? null : input.mode,
    p_by: ctx.memberId, p_session_level: ctx.level, p_device: ctx.deviceId,
  });
  if (error) return { ok: false, error: friendly(error) };
  revalidatePath("/employee/lab");
  const r = data as { invoice_id: string; invoice_no: string; lab_no: number; due: number };
  return { ok: true, id: r.invoice_id, no: r.invoice_no, labNo: Number(r.lab_no), due: Number(r.due ?? 0) };
}

// ── tests and rates ──────────────────────────────────────────────────────────
export async function saveLabTest(fd: FormData): Promise<{ ok: true; message: string } | Fail> {
  const ctx = await lab("manage_lab_tests");
  const id = String(fd.get("id") ?? ""), name = s(fd.get("name"), 120), raw = String(fd.get("price") ?? "").trim(), price = Number(raw);
  if (id && !UUID.test(id)) return { ok: false, error: "That test wasn't found." };
  if (name.length < 2) return { ok: false, error: "Enter the test name." };
  if (raw === "" || !Number.isFinite(price) || price < 0 || price > 1_000_000) return { ok: false, error: "Enter the rate in rupees." };
  const outsourced = fd.get("where") === "outsource";
  const row = { name, price_npr: Math.round(price * 100) / 100, is_outsourced: outsourced, outsource_lab: outsourced ? s(fd.get("outsource_lab"), 120) || null : null };
  const db = serviceClient();
  const { data, error } = id
    ? await db.from("lab_tests").update({ ...row, is_active: fd.get("is_active") === "on" }).eq("tenant_id", ctx.tenantId).eq("id", id).select("id").maybeSingle<{ id: string }>()
    : await db.from("lab_tests").insert({ ...row, tenant_id: ctx.tenantId, created_by: ctx.memberId }).select("id").single<{ id: string }>();
  if (error) return { ok: false, error: friendly(error) };
  if (!data) return { ok: false, error: "That test wasn't found." };
  await log(ctx, id ? "lab_test.update" : "lab_test.create", "lab_test", data.id, { name, price: row.price_npr, outsourced });
  revalidatePath("/employee/lab");
  return { ok: true, message: id ? "Saved." : `${name} added.` };
}

// ── referrals, collection centres and agents ─────────────────────────────────
export async function saveReferrer(fd: FormData): Promise<{ ok: true; message: string; id: string; name: string } | Fail> {
  const ctx = await lab("manage_lab_orders");
  const id = String(fd.get("id") ?? ""), name = s(fd.get("name"), 120), phone = normalizePhone(String(fd.get("phone") ?? "")), bad = phoneProblem(phone);
  if (id && !UUID.test(id)) return { ok: false, error: "That referrer wasn't found." };
  if (name.length < 2) return { ok: false, error: "Enter the doctor's name." };
  if (!phone) return { ok: false, error: "Enter the doctor's number." };
  if (bad) return { ok: false, error: bad };
  const email = s(fd.get("email"), 120).toLowerCase();
  if (email && !EMAIL.test(email)) return { ok: false, error: "Enter a valid email address." };
  const row = { name, phone, organisation: s(fd.get("organisation"), 120) || null, address: s(fd.get("address"), 200) || null, email: email || null, note: s(fd.get("note"), 200) || null };
  const db = serviceClient();
  const { data, error } = id
    ? await db.from("lab_referrers").update({ ...row, is_active: fd.get("is_active") === "on" }).eq("tenant_id", ctx.tenantId).eq("id", id).select("id").maybeSingle<{ id: string }>()
    : await db.from("lab_referrers").insert({ ...row, tenant_id: ctx.tenantId, created_by: ctx.memberId }).select("id").single<{ id: string }>();
  if (error) return { ok: false, error: friendly(error) };
  if (!data) return { ok: false, error: "That referrer wasn't found." };
  await log(ctx, id ? "lab_referrer.update" : "lab_referrer.create", "lab_referrer", data.id, { name });
  revalidatePath("/employee/lab");
  return { ok: true, message: id ? "Saved." : `${name} added.`, id: data.id, name };
}

export async function saveLabPlace(fd: FormData): Promise<{ ok: true; message: string; id: string; name: string } | Fail> {
  const ctx = await lab("manage_lab_orders");
  const id = String(fd.get("id") ?? ""), kind = String(fd.get("kind") ?? ""), name = s(fd.get("name"), 80), phone = normalizePhone(String(fd.get("phone") ?? "")), bad = phoneProblem(phone);
  if ((id && !UUID.test(id)) || !["centre", "agent"].includes(kind)) return { ok: false, error: "That entry wasn't found." };
  if (name.length < 2) return { ok: false, error: "Enter a name." };
  if (kind === "centre" && name.toLowerCase() === "main") return { ok: false, error: "Main is already there: it is the clinic itself." };
  if (bad) return { ok: false, error: bad };
  const db = serviceClient();
  const { data, error } = id
    ? await db.from("lab_places").update({ name, phone: phone || null, is_active: fd.get("is_active") === "on" }).eq("tenant_id", ctx.tenantId).eq("id", id).eq("kind", kind).select("id").maybeSingle<{ id: string }>()
    : await db.from("lab_places").insert({ tenant_id: ctx.tenantId, kind, name, phone: phone || null }).select("id").single<{ id: string }>();
  if (error) return { ok: false, error: friendly(error) };
  if (!data) return { ok: false, error: "That entry wasn't found." };
  await log(ctx, id ? "lab_place.update" : "lab_place.create", "lab_place", data.id, { kind, name });
  revalidatePath("/employee/lab");
  return { ok: true, message: id ? "Saved." : `${name} added.`, id: data.id, name };
}
