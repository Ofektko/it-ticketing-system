"use client";

import { useEffect, useEffectEvent, useState } from "react";
import { unstable_isUnrecognizedActionError } from "next/navigation";

/** Self-recovery in the browser: a crashed page tries again by itself, without losing a form that was being sent. */

const TRIES_KEY = "helpdesk:recover";
const DRAFT_KEY = "helpdesk:draft";
const RESTORE_KEY = "helpdesk:restore";
const DELAYS = [1500, 5000];
/** After this long, a new crash is a new problem and gets its own tries. */
const FORGET_MS = 60_000;

/** The page belongs to a version that was replaced while it was open: only a full reload can help. */
function isOldVersion(error: unknown) {
  if (unstable_isUnrecognizedActionError(error)) return true;
  const e = error as { name?: string; message?: string } | null;
  return e?.name === "ChunkLoadError" || /loading (css )?chunk|dynamically imported module/i.test(e?.message ?? "");
}

/** Which try this is on this page: 0, 1, or null when the automatic tries are used up. */
function nextTry(): number | null {
  try {
    const last = JSON.parse(sessionStorage.getItem(TRIES_KEY) ?? "null") as { path: string; n: number; at: number } | null;
    const n = last && last.path === location.pathname && Date.now() - last.at < FORGET_MS ? last.n + 1 : 0;
    if (n >= DELAYS.length) return null;
    sessionStorage.setItem(TRIES_KEY, JSON.stringify({ path: location.pathname, n, at: Date.now() }));
    return n;
  } catch {
    return null; // storage is blocked, so tries can't be counted: leave it to the button
  }
}

/** For error pages: retries twice, then leaves the person with the button. Returns whether a try is on its way. */
export function useAutoRecover(error: unknown, retry: () => void) {
  const [trying, setTrying] = useState(true);
  const recover = useEffectEvent((n: number) => {
    if (n > 0 || isOldVersion(error)) location.reload();
    else retry();
  });
  useEffect(() => {
    console.error(error);
    const n = nextTry();
    try {
      if (sessionStorage.getItem(DRAFT_KEY)) sessionStorage.setItem(RESTORE_KEY, "1");
    } catch {}
    const id = setTimeout(() => {
      if (n === null) setTrying(false);
      else recover(n);
    }, n === null ? 0 : DELAYS[n]);
    return () => clearTimeout(id);
  }, [error]);
  return trying;
}

/** Keeps what was typed (not the file) in this tab only, from the moment of sending until the next visit to the form. */
export function saveDraft(form: HTMLFormElement) {
  try {
    const values = Object.fromEntries([...new FormData(form).entries()].filter(([, v]) => typeof v === "string"));
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify(values));
  } catch {}
}

/** The kept form, only when the page is coming back from a crash. Any other visit starts clean. */
export function takeDraft(): Record<string, string> | null {
  try {
    const draft = sessionStorage.getItem(RESTORE_KEY) ? sessionStorage.getItem(DRAFT_KEY) : null;
    sessionStorage.removeItem(RESTORE_KEY);
    sessionStorage.removeItem(DRAFT_KEY);
    return draft ? JSON.parse(draft) : null;
  } catch {
    return null;
  }
}
