"use client";

import { useEffect } from "react";
import { INBOX_CHANGED } from "@/components/inbox-bell";
import { markTicketRead } from "../../actions";

/** Runs in the browser, not while rendering: a prefetched page must not count as read. */
export function MarkRead({ ticketId, lastEventId }: { ticketId: number; lastEventId: number }) {
  useEffect(() => {
    markTicketRead(ticketId, lastEventId).then(
      () => window.dispatchEvent(new Event(INBOX_CHANGED)),
      () => {}, // offline: the bell simply keeps its count
    );
  }, [ticketId, lastEventId]);
  return null;
}
