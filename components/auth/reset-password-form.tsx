"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { resetPassword } from "@/app/actions/password-reset";
import { Button } from "@/components/ui/primitives";
import { authInput } from "./auth-frame";

export function ResetPasswordForm({ token, login }: { token: string; login: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        setError(null);
        start(async () => {
          const r = await resetPassword({ token, password: String(f.get("password")), confirm: String(f.get("confirm")) });
          if (r.ok) { router.replace(r.redirectTo); router.refresh(); } else setError(r.error);
        });
      }}
    >
      <label className="block"><span className="mb-1 block text-sm font-medium">Sign-in</span>
        <input value={login} readOnly autoComplete="username" className={`${authInput} bg-sunken`} /></label>
      <label className="block"><span className="mb-1 block text-sm font-medium">New password</span>
        <input name="password" type="password" minLength={10} required autoComplete="new-password" className={authInput} />
        <span className="mt-1 block text-xs text-ink-faint">At least 10 characters.</span></label>
      <label className="block"><span className="mb-1 block text-sm font-medium">Repeat new password</span>
        <input name="confirm" type="password" minLength={10} required autoComplete="new-password" className={authInput} /></label>
      {error ? <p role="alert" className="rounded-control bg-alert-tint px-3 py-2 text-sm text-alert">{error}</p> : null}
      <Button type="submit" className="w-full" disabled={pending}>{pending ? "Saving…" : "Save new password"}</Button>
      <p className="text-sm text-ink-faint">Saving signs you out everywhere else.</p>
    </form>
  );
}
