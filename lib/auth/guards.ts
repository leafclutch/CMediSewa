import "server-only";
import { redirect } from "next/navigation";
import { SESSION_MS } from "./session";
import { getAuthIdentity, getPlatformAdmin, type PlatformAdmin, type AuthIdentity } from "./current-user";

export const SUPERADMIN_LOGIN = "/superadmin/login";

/**
 * The Super Admin authority (L1). Both must hold, checked on every request:
 *   1. a verified session (email + password),
 *   2. an ACTIVE platform_admins row (live; deactivation is immediate),
 *   3. signed in within the last SESSION_DAYS (14); older sessions sign in again.
 * proxy.ts only redirects signed-out visitors; THIS is the authority.
 */
export async function requireSuperAdmin(): Promise<{ identity: AuthIdentity; admin: PlatformAdmin }> {
  const identity = await getAuthIdentity();
  if (!identity) redirect(SUPERADMIN_LOGIN);
  const admin = await getPlatformAdmin(identity.id);
  if (!admin) redirect(`${SUPERADMIN_LOGIN}?denied=1`);
  if (identity.authAt && Date.now() - identity.authAt.getTime() > SESSION_MS) redirect(`${SUPERADMIN_LOGIN}?expired=1`);
  return { identity, admin };
}

