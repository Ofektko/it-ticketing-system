"use client";

import { useFormStatus } from "react-dom";

/** A submit button for a slow action: it says that something is happening, and cannot be pressed twice. */
export function PendingButton({ children, pending: label }: { children: React.ReactNode; pending: string }) {
  const { pending } = useFormStatus();
  return (
    <button className="btn shrink-0" disabled={pending} aria-busy={pending}>
      {pending ? label : children}
    </button>
  );
}
