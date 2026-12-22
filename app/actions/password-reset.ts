"use server";

import { createClient } from "@supabase/supabase-js";
import { serviceClient } from "@/lib/supabase/service";
import { createSessionClient } from "@/lib/supabase/server";
import { hmac } from "@/lib/auth/hmac";
import { sessionIdOf, writeAssurance } from "@/lib/auth/session";

export type ResetResult = { ok: true; redirectTo: string } | { ok: false; error: string };
const DEAD = "This reset link has expired or was already used. Ask CMediSewa for a new one.";

type Preview = { tenant_id: string; tenant_slug: string; member_id: string; membership_role: string; auth_user_id: string };

/**
 * D-163: set a new password from a one-time reset link made by the Super Admin. Then every
 * other sign-in of this person ends (a global sign-out), and they are signed in here.
 */
export async function resetPassword(input: { token: string; password: string; confirm: string }): Promise<ResetResult> {
  const password = String(input.password ?? "");
  if (password.length < 10) return { ok: false, error: "Use at least 10 characters for your password." };
  if (password !== String(input.confirm ?? "")) return { ok: false, error: "The two passwords don't match." };
  const token = String(input.token ?? "");
  if (!/^[A-Za-z0-9_-]{30,80}$/.test(token)) return { ok: false, error: DEAD };

  const db = serviceClient();
  const hash = hmac("reset", token);
  const { data: r } = await db.rpc("password_reset_preview", { p_token_hash: hash }).maybeSingle<Preview>();
  if (!r) return { ok: false, error: DEAD };
  const { data: u } = await db.auth.admin.getUserById(r.auth_user_id);
  const email = u.user?.email;
  if (!email) return { ok: false, error: "Could not find this account. Ask CMediSewa for help." };

  const { error: ue } = await db.auth.admin.updateUserById(r.auth_user_id, { password });
  if (ue) return { ok: false, error: /password/i.test(ue.message) ? "Choose a stronger password." : "Could not save the new password. Try again." };
  const { error: ce } = await db.rpc("use_password_reset", { p_token_hash: hash });
  if (ce) return { ok: false, error: DEAD };

  // End every existing sign-in: a throwaway sign-in gives a token for the global sign-out.
  const probe = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: p } = await probe.auth.signInWithPassword({ email, password });
  if (p.session) await db.auth.admin.signOut(p.session.access_token, "global");
  await db.from("session_assurance").delete().eq("auth_user_id", r.auth_user_id);

  // Signed in on this device with the new password.
  const supabase = await createSessionClient();
  await supabase.auth.signOut({ scope: "local" });
  const { data: s } = await supabase.auth.signInWithPassword({ email, password });
  const sessionId = s.session ? sessionIdOf(s.session.access_token) : null;
  if (!sessionId) return { ok: true, redirectTo: `/login/${r.tenant_slug}` };
  await writeAssurance({ sessionId, authUserId: r.auth_user_id, tenantId: r.tenant_id, memberId: r.member_id,
    level: "A2", method: "password", passwordAuthAt: new Date(), reauthAt: new Date() });
  return { ok: true, redirectTo: r.membership_role === "tenant_admin" ? "/admin" : "/employee" };
}
