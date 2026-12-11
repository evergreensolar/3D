"use client";
import { useEffect, useRef } from "react";

export function AutoSubmit({ ticket }: { ticket: string }) {
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => { form.current?.submit(); }, []);
  return (
    <form ref={form} method="post" action="/api/sso" className="mt-4">
      <input type="hidden" name="ticket" value={ticket} />
      <button type="submit" className="btn btn-primary">Continue</button>
    </form>
  );
}
