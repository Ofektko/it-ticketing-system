"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatDate } from "@/lib/constants";

/** Fired after a ticket was marked as read, so the count drops at once. */
export const INBOX_CHANGED = "inbox-changed";
const POLL_MS = 30_000;

type Inbox = {
  count: number;
  /** Managers only: space is running out, and this login has not seen it yet. Level 0 is a test from Settings. */
  capacity?: { level: number; used_percent: number; backup: string | null; created_at: string } | null;
  items: { id: number; ticket_id: number; kind: "requester_reply" | "reopen"; body: string; created_at: string; requester_name: string }[];
};

/**
 * Notification bell: messages from requesters this login has not seen yet, with a red count.
 * Choosing one opens the ticket ready to answer, and opening a ticket clears its messages.
 * Managers also see here that space is running out; choosing that opens the backups in Settings.
 */
export function InboxBell() {
  const pathname = usePathname();
  const box = useRef<HTMLDivElement>(null);
  const [inbox, setInbox] = useState<Inbox>({ count: 0, items: [] });
  const [open, setOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/admin/inbox", { redirect: "error" }); // logged out → keep the last count
      if (res.ok) setInbox(await res.json());
    } catch {}
  }, []);

  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "visible") void load();
    };
    const first = setTimeout(tick, 0);
    const id = setInterval(tick, POLL_MS);
    document.addEventListener("visibilitychange", tick);
    window.addEventListener(INBOX_CHANGED, tick);
    return () => {
      clearTimeout(first);
      clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener(INBOX_CHANGED, tick);
    };
  }, [load, pathname]);

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  const { items, capacity } = inbox;
  const count = inbox.count + (capacity ? 1 : 0);
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={capacity ? `התראות חדשות: ${count}` : count ? `הודעות חדשות ממשתמשים: ${count}` : "אין הודעות חדשות ממשתמשים"}
        title={capacity ? "התראות" : "הודעות ממשתמשים"}
        className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-surface/80 text-lg shadow-sm ring-1 ring-slate-200 backdrop-blur transition hover:scale-105"
      >
        🔔
        {count > 0 && (
          <span data-inbox-count className="absolute -end-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-xs font-bold text-white">
            {count > 99 ? "99+" : count}
          </span>
        )}
      </button>
      {open && (
        <div className="fixed inset-x-4 top-16 z-40 rounded-2xl bg-surface p-2 shadow-xl ring-1 ring-slate-200 sm:absolute sm:inset-x-auto sm:end-0 sm:top-11 sm:w-96">
          {capacity && (
            <Link
              href={`/admin/handlers?notice=${capacity.level}#backups`}
              prefetch={false}
              onClick={() => setOpen(false)}
              className="mb-1 block rounded-xl bg-red-50 px-3 py-2 ring-1 ring-red-200 transition hover:bg-red-100"
            >
              <span className="flex items-baseline justify-between gap-2">
                <span className="font-semibold text-red-700">{capacity.level ? `⚠️ המקום במערכת מלא ב-${capacity.used_percent}%` : "🧪 בדיקה: כך תיראה התראה על מקום"}</span>
                <span className="shrink-0 text-xs text-slate-500">{formatDate(capacity.created_at)}</span>
              </span>
              <span className="text-slate-600">
                {capacity.backup ? "קובץ אקסל עם המידע מוכן להורדה בהגדרות." : "יצירת קובץ האקסל נכשלה. המערכת תנסה שוב."}
              </span>
            </Link>
          )}
          <p className="px-3 py-2 font-semibold">הודעות חדשות ממשתמשים</p>
          {items.length ? (
            <ul className="max-h-96 space-y-1 overflow-y-auto">
              {items.map((m) => (
                <li key={m.id}>
                  <Link
                    href={`/admin/tickets/${m.ticket_id}?reply=1#comment`}
                    prefetch={false}
                    onClick={() => setOpen(false)}
                    className="block rounded-xl px-3 py-2 transition hover:bg-violet-50"
                  >
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="font-semibold">{m.requester_name}</span>
                      <span className="shrink-0 text-xs text-slate-500">#{m.ticket_id} · {formatDate(m.created_at)}</span>
                    </span>
                    {m.kind === "reopen" && <span className="text-xs font-semibold text-orange-700">פתיחה מחדש</span>}
                    <span className="line-clamp-2 text-slate-600">{m.body}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-3 pb-3 text-slate-500">אין הודעות חדשות.</p>
          )}
        </div>
      )}
    </div>
  );
}
