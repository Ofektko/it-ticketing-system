"use client";

import { useActionState } from "react";
import { sendReply, type ReplyState } from "./actions";

/** The requester's side of the conversation, on every open ticket. */
export function ReplyForm({ token, waiting }: { token: string; waiting: boolean }) {
  const [state, action, pending] = useActionState<ReplyState, FormData>(sendReply.bind(null, token), {});
  return (
    <form id="reply" action={action} className={`card mt-6 scroll-mt-6 space-y-3 ${waiting ? "ring-2 ring-purple-300" : ""}`}>
      <div>
        <label htmlFor="reply-text" className="text-lg font-bold">
          {waiting ? "הצוות מחכה לתשובה שלך" : "רוצה להוסיף משהו לפנייה?"}
        </label>
        <p className="text-sm text-slate-600">ההודעה תגיע ישירות לצוות שמטפל בפנייה.</p>
      </div>
      {state.error && (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{state.error}</p>
      )}
      <textarea
        id="reply-text" name="message" rows={3} required minLength={2} maxLength={2000} className="field"
        defaultValue={state.message ?? ""} placeholder="כתבו כאן את התשובה או ההערה…"
      />
      <button className="btn" disabled={pending}>{pending ? "שולח…" : "שליחה לצוות"}</button>
    </form>
  );
}
