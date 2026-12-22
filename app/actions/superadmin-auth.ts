"use server";

import { redirect } from "next/navigation";
import { createSessionClient } from "@/lib/supabase/server";
import { getPlatformAdmin } from "@/lib/auth/current-user";
import { SUPERADMIN_LOGIN } from "@/lib/auth/guards";
import { audit } from "@/lib/audit";

export type ActionResult = { ok: true; redirectTo: string } | { ok: false; error: string };

const GENERIC_FAIL = "Email or password is incorrect.";

/**
 * L1 sign-in: email + password. Only platform admins may continue; anyone else is signed
 * straight back out and gets the SAME message as a wrong password, so this form never reveals
 * which accounts exist or which are admins.
 */
export async function signInSuperAdmin(input: { email: string; password: string }): Promise<ActionResult> {
  const email = String(input.email ?? "").trim().toLowerCase();
  const password = String(input.password ?? "");
  if (!email || !password) return { ok: false, error: "Enter your email and password." };

  const supabase = await createSessionClient();
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error || !data.user) {
    const rateLimited = error?.status === 429;
    const badCredentials = error?.code === "invalid_credentials";
    // Record WHAT Supabase Auth said (code/status/message; never the password), so a
    // misconfiguration (wrong key, unreachable Auth) is not mistaken for a wrong password.
    await audit({ actorKind: "platform_admin", action: "auth.superadmin_signin", outcome: badCredentials ? "denied" : "error",
      reason: rateLimited ? "rate_limited" : badCredentials ? "bad_credentials" : "auth_error",
      detail: { email_domain: email.split("@")[1] ?? null, code: error?.code ?? null, status: error?.status ?? null, message: error?.message?.slice(0, 200) ?? null } });
    if (rateLimited) return { ok: false, error: "Too many attempts. Wait a few minutes and try again." };
    if (badCredentials) return { ok: false, error: GENERIC_FAIL };
    return { ok: false, error: "Sign-in is unavailable right now. Try again, or check the server configuration." };
  }

  const admin = await getPlatformAdmin(data.user.id);
  if (!admin) {
    await supabase.auth.signOut({ scope: "local" });
    await audit({ actorKind: "platform_admin", actorId: data.user.id, action: "auth.superadmin_signin", outcome: "denied", reason: "not_platform_admin" });
    return { ok: false, error: GENERIC_FAIL };
  }

  await audit({ actorKind: "platform_admin", actorId: admin.id, sessionLevel: "A2", action: "auth.superadmin_password", outcome: "success" });
  return { ok: true, redirectTo: "/superadmin" };
}

/** Sign out of THIS device only (HRestroSewa lesson: global sign-out broke installed PWAs). */
export async function signOutSuperAdmin(): Promise<void> {
  const supabase = await createSessionClient();
  const { data } = await supabase.auth.getClaims();
  if (data?.claims?.sub) {
    const admin = await getPlatformAdmin(data.claims.sub).catch(() => null);
    if (admin) await audit({ actorKind: "platform_admin", actorId: admin.id, action: "auth.superadmin_signout" }).catch(() => {});
  }
  await supabase.auth.signOut({ scope: "local" });
  redirect(SUPERADMIN_LOGIN);
}
