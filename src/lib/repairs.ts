import type { SupabaseClient } from "@supabase/supabase-js";
import { log } from "./log";

/** Everything the system repairs by itself. Kept in system_repairs for troubleshooting; nobody is bothered with it. */
export type Repair =
  | "mail_resent" | "mail_given_up"
  | "ticket_saved_on_retry" | "ticket_saved_without_file" | "ticket_resumed"
  | "old_files_removed" | "orphan_files_removed" | "files_removed_for_space" | "tickets_archived"
  | "daily_caught_up" | "backup_created";

/** Never throws: failing to write the history must not undo the repair itself. */
export async function recordRepair(db: SupabaseClient, kind: Repair, amount = 1, ticketId?: number) {
  log.info("repair.done", { kind, amount, ticketId });
  const { error } = await db.from("system_repairs").insert({ kind, amount, ticket_id: ticketId ?? null });
  if (error) log.error("repair.record_failed", { kind, error });
}
