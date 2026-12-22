import { AuthFrame } from "@/components/auth/auth-frame";
import { ResetPasswordForm } from "@/components/auth/reset-password-form";
import { serviceClient } from "@/lib/supabase/service";
import { hmac } from "@/lib/auth/hmac";

export const metadata = { title: "Choose a new password", robots: { index: false } };
export const dynamic = "force-dynamic";

// D-163: one-time password reset link made by the Super Admin. Shows only the clinic and the
// person's name and sign-in; a dead link says so without revealing anything else.
export default async function ResetPassword({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const valid = /^[A-Za-z0-9_-]{30,80}$/.test(token);
  const { data } = valid
    ? await serviceClient().rpc("password_reset_preview", { p_token_hash: hmac("reset", token) }).maybeSingle<{ tenant_name: string; member_name: string; email: string | null; username: string | null }>()
    : { data: null };
  if (!data) {
    return (
      <AuthFrame brand={<p className="text-2xl font-semibold">CMediSewa</p>} subtitle="Password reset">
        <p className="text-ink-soft">This reset link has expired or was already used. Ask CMediSewa for a new one.</p>
      </AuthFrame>
    );
  }
  return (
    <AuthFrame brand={<p className="text-xl font-semibold">{data.tenant_name}</p>} subtitle={`${data.member_name}, choose a new password.`}>
      <ResetPasswordForm token={token} login={data.email ?? `Username: ${data.username}`} />
    </AuthFrame>
  );
}
