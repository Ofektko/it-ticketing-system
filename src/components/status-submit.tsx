"use client";

import { useEffect, useRef, useState } from "react";

/**
 * The ticket form's submit button. When the technician picks "resolved" it turns into a
 * green "close ticket" button and asks what was done: mandatory, because it goes into the
 * e-mail the requester gets the moment the ticket closes.
 */
export function StatusSubmit({ current }: { current: string }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [status, setStatus] = useState(current);
  const [handler, setHandler] = useState<string | null>(null);

  useEffect(() => {
    const form = ref.current?.form;
    const select = form?.elements.namedItem("status");
    const who = form?.elements.namedItem("handler_id");
    if (!(select instanceof HTMLSelectElement) || !(who instanceof HTMLSelectElement)) return;
    const sync = () => {
      setStatus(select.value);
      setHandler(who.value);
    };
    sync();
    form!.addEventListener("change", sync);
    return () => form!.removeEventListener("change", sync);
  }, []);

  const closing = status === "resolved" && current !== "resolved";
  const noHandler = closing && handler === "";

  return (
    <div className="space-y-2">
      {noHandler && (
        <p role="alert" className="rounded-lg bg-red-50 p-2.5 text-xs font-semibold leading-relaxed text-red-800 ring-1 ring-red-200">
          לא ניתן לסגור פנייה ללא גורם מטפל – יש לבחור גורם מטפל.
        </p>
      )}
      {closing && !noHandler && (
        <div className="rounded-lg bg-green-50 p-2.5 ring-1 ring-green-200">
          <label htmlFor="closing_note" className="label">מה נעשה? (חובה)</label>
          <textarea
            id="closing_note" name="closing_note" rows={3} required minLength={3} maxLength={2000} className="field"
            placeholder="לדוגמה: הוחלף כבל הרשת והחיבור נבדק"
          />
          <p className="mt-1 text-xs text-green-900">הטקסט יישלח למשתמש במייל הסגירה ויוצג בעמוד המעקב.</p>
        </div>
      )}
      <button
        ref={ref}
        disabled={noHandler}
        className={`disabled:cursor-not-allowed disabled:opacity-50 btn w-full ${closing ? "bg-green-600 hover:bg-green-700" : ""}`}
      >
        {closing ? "✓ סגירת הפנייה" : "שמירה"}
      </button>
    </div>
  );
}
