"use client";
import { useActionState } from "react";
import { forgotReset, forgotSend } from "../actions";

type S = { sent?: boolean; email?: string; message?: string; devCode?: string; error?: string } | null;

export function ForgotForm() {
  const [sendState, sendAction, sending] = useActionState<S, FormData>(forgotSend, null);
  const [resetState, resetAction, saving] = useActionState<S, FormData>(forgotReset, null);
  const st = resetState ?? sendState;
  const email = st?.email ?? "";
  if (!sendState?.sent) {
    return (
      <form action={sendAction} className="space-y-4">
        <div>
          <label className="label" htmlFor="email">Email</label>
          <input className="input" id="email" name="email" type="email" autoComplete="username" defaultValue={email} required />
        </div>
        {sendState?.error && <p className="text-sm text-red-600" role="alert">{sendState.error}</p>}
        <button className="btn-primary w-full" disabled={sending}>{sending ? "Sending…" : "Send code on WhatsApp / email"}</button>
      </form>
    );
  }
  return (
    <div className="space-y-4">
      <p className="rounded-xl bg-brand-50 px-3 py-2 text-sm text-brand-700" role="status">{sendState.message}</p>
      {sendState.devCode && <p className="rounded-lg bg-amber-50 p-2 text-center text-xs text-amber-800">Development mode — code: <b>{sendState.devCode}</b></p>}
      <form action={resetAction} className="space-y-4">
        <input type="hidden" name="email" value={email} />
        <input type="email" name="username" autoComplete="username" value={email} readOnly hidden />
        <div>
          <label className="label" htmlFor="code">6-digit code</label>
          <input className="input text-center text-xl font-semibold tracking-[0.4em]" id="code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required />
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
        {resetState?.error && <p className="text-sm text-red-600" role="alert">{resetState.error}</p>}
        <button className="btn-primary w-full" disabled={saving}>{saving ? "Saving…" : "Set new password"}</button>
      </form>
      <form action={sendAction}>
        <input type="hidden" name="email" value={email} />
        <button className="text-sm text-brand-700 disabled:text-slate-400" disabled={sending}>Send the code again</button>
        {sendState?.error && <p className="mt-1 text-sm text-red-600" role="alert">{sendState.error}</p>}
      </form>
    </div>
  );
}
