import type { SupabaseClient } from "@supabase/supabase-js";
import { log } from "./log";

/** Everything the system repairs by itself, with the wording managers see in Settings. */
export const REPAIRS = {
  mail_resent: "מיילים שנכשלו ונשלחו שוב בהצלחה",
  mail_given_up: "מיילים שלא נשלחו גם אחרי כל הניסיונות",
  ticket_saved_on_retry: "פנייה נשמרה בניסיון חוזר",
  ticket_saved_without_file: "פנייה נשמרה בלי הקובץ, כי ההעלאה נכשלה",
  ticket_resumed: "פניות שהפונה ענה בהן הוחזרו לטיפול",
  old_files_removed: "קבצים ישנים של פניות סגורות נמחקו",
  orphan_files_removed: "קבצים שלא שייכים לאף פנייה נמחקו",
  daily_caught_up: "התחזוקה היומית לא רצה בזמן והושלמה",
  backup_created: "נוצר גיבוי אקסל כי המקום עומד להיגמר",
} as const;
export type Repair = keyof typeof REPAIRS;

export const repairLabel = (kind: string) => REPAIRS[kind as Repair] ?? kind;

/** Never throws: failing to write the history must not undo the repair itself. */
export async function recordRepair(db: SupabaseClient, kind: Repair, amount = 1, ticketId?: number) {
  log.info("repair.done", { kind, amount, ticketId });
  const { error } = await db.from("system_repairs").insert({ kind, amount, ticket_id: ticketId ?? null });
  if (error) log.error("repair.record_failed", { kind, error });
}
