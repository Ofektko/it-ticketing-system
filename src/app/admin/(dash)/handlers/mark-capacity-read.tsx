"use client";

import { useEffect } from "react";
import { INBOX_CHANGED } from "@/components/inbox-bell";
import { markCapacityRead } from "../actions";

/** The manager came here from the bell's notice about space, so this login has seen it. */
export function MarkCapacityRead({ level }: { level: number }) {
  useEffect(() => {
    markCapacityRead(level).then(
      () => window.dispatchEvent(new Event(INBOX_CHANGED)),
      () => {}, // offline: the bell simply keeps its count
    );
  }, [level]);
  return null;
}
