"use client";
import { useActionState } from "react";
import { changePassword } from "../actions";

export function ChangePasswordForm({ email }: { email: string }) {
  const [state, action, pending] = useActionState(changePassword, null);
  return (
    <form action={action} className="space-y-4">
      {/* lets password managers save the new password under the right account */}
      <input type="email" name="username" autoComplete="username" value={email} readOnly hidden />
      <div>
        <label className="label" htmlFor="current">Current password</label>
        <input className="input" id="current" name="current" type="password" autoComplete="current-password" required />
      </div>
      <div>
        <label className="label" htmlFor="password">New password</label>
        <input className="input" id="password" name="password" type="password" autoComplete="new-password" minLength={8} maxLength={100} required />
        <p className="mt-1 text-xs text-muted">At least 8 characters, with letters and a number.</p>
      </div>
      <div>
        <label className="label" htmlFor="again">New password again</label>
        <input className="input" id="again" name="again" type="password" autoComplete="new-password" minLength={8} maxLength={100} required />
      </div>
      {state?.error && <p className="text-sm text-red-600" role="alert">{state.error}</p>}
      <button className="btn-primary w-full" disabled={pending}>{pending ? "Saving…" : "Save new password"}</button>
    </form>
  );
}
