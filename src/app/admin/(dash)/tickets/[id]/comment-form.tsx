"use client";

import { useState } from "react";
import { addComment } from "../../actions";

/**
 * Internal note or reply to the requester. `replyMode` (from the notification bell) opens it
 * ready to answer. "Waiting for an answer" is offered only with a reply, so both go in one e-mail.
 */
export function CommentForm({ ticketId, replyMode, canWait }: { ticketId: number; replyMode: boolean; canWait: boolean }) {
  const [isPublic, setPublic] = useState(replyMode);
  return (
    <form action={addComment.bind(null, ticketId)} className="mt-4 space-y-2 border-t pt-4">
      <textarea
        id="comment" name="body" rows={3} required maxLength={5000} autoFocus={replyMode} className="field scroll-mt-24"
        placeholder="כתבו הערה או תשובה…"
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-1.5">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="is_public" className="h-4 w-4" checked={isPublic} onChange={(e) => setPublic(e.target.checked)} />
            שליחה כתשובה לפונה (במייל ובעמוד המעקב שלו)
          </label>
          {isPublic && canWait && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="wait" className="h-4 w-4" />
              ממתינים לתשובת הפונה (השעון ייעצר עד שישיב)
            </label>
          )}
        </div>
        <button className="btn">{isPublic ? "שליחה לפונה" : "הוספה"}</button>
      </div>
    </form>
  );
}
