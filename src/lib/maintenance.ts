import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "./supabase/admin";
import { LIMITS, MB, capacityStep, percent } from "./capacity";
import { STATUSES } from "./constants";
import { createBackup } from "./excel-backup";
import { log } from "./log";
import { managersEmail } from "./mail";
import { emailManagers, resendFailedMail } from "./notifications";
import { recordRepair } from "./repairs";

const DAY = 86_400_000;
const site = () => process.env.NEXT_PUBLIC_SITE_URL ?? "";

export const retentionDays = () => Math.max(30, Number(process.env.ATTACHMENT_RETENTION_DAYS) || 180);

/**
 * Quick repairs, run in the background of ordinary requests (staff bell, new ticket, health check).
 * The free hosting plan allows one scheduled run a day, which is too slow for a failed e-mail; this
 * needs no scheduler. The database lets one caller through every two minutes, so it costs almost nothing.
 */
export async function selfHeal() {
  try {
    const db = createAdminClient();
    const { data: mine } = await db.rpc("claim_job", { p_key: "quick", p_every: "2 minutes" });
    if (!mine) return;

    await resendFailedMail();
    await resumeAnswered(db);

    // The scheduled run did not happen (or failed): do it now.
    const { data: missed } = await db.rpc("claim_job", { p_key: "daily", p_every: "26 hours" });
    if (missed) {
      await recordRepair(db, "daily_caught_up");
      await runMaintenance();
    }
  } catch (error) {
    log.error("self_heal.failed", { error }); // the next request tries again
  }
}

/** The requester answered but the ticket stayed "waiting": give it back to the team. */
async function resumeAnswered(db: SupabaseClient) {
  const { data, error } = await db.rpc("resume_answered_tickets");
  if (error) return log.error("self_heal.resume_failed", { error });
  const ids = (data ?? []) as number[];
  if (!ids.length) return;
  await db.from("ticket_events").insert(ids.map((id) => ({
    ticket_id: id, kind: "status", body: `סטטוס שונה אוטומטית אחרי תשובת הפונה: ${STATUSES.waiting} ← ${STATUSES.in_progress}`,
  })));
  await recordRepair(db, "ticket_resumed", ids.length);
}

/**
 * The daily run. Every step stands alone: one that fails is logged and the others still run.
 * After a failure the job is due again within the hour instead of tomorrow.
 */
export async function runMaintenance() {
  const db = createAdminClient();
  const failed: string[] = [];
  const step = async <T>(name: string, run: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      log.error("maintenance.step_failed", { step: name, error });
      failed.push(name);
      return fallback;
    }
  };

  const purged = await step("old_files", () => removeOldFiles(db), 0);
  const orphans = await step("orphan_files", () => removeOrphanFiles(db), 0);
  await step("logs", () => trimLogs(db), undefined);
  // Space is measured after the clean-up, so a backup is made only when cleaning was not enough.
  const alerts = await step("health", () => checkHealth(db), []);

  const ranAt = failed.length ? Date.now() - 25 * 3_600_000 : Date.now();
  await db.from("maintenance_state").upsert({ key: "daily", ran_at: new Date(ranAt).toISOString() });
  log.info("cron.maintenance", { purged, orphans, alerts: alerts.length, failed });
  return { ok: !failed.length, purged, orphans, retentionDays: retentionDays(), alerts: alerts.length, failed };
}

/** Attachments of tickets closed long ago. The tickets stay, so statistics never lose history. */
async function removeOldFiles(db: SupabaseClient) {
  const days = retentionDays();
  const cutoff = new Date(Date.now() - days * DAY).toISOString();
  let removed = 0;
  for (let batch = 0; batch < 10; batch++) {
    const { data, error } = await db
      .from("tickets").select("id, attachment_path")
      .not("attachment_path", "is", null).not("closed_at", "is", null).lt("closed_at", cutoff)
      .order("closed_at").limit(200);
    if (error) throw error;
    if (!data.length) break;

    const { error: fileError } = await db.storage.from("attachments").remove(data.map((t) => t.attachment_path!));
    if (fileError) throw fileError;
    const ids = data.map((t) => t.id);
    // If this fails the files are already gone, and the next run finishes the same tickets.
    const { error: updateError } = await db.from("tickets").update({ attachment_path: null }).in("id", ids);
    if (updateError) throw updateError;
    await db.from("ticket_events").insert(ids.map((id) => ({
      ticket_id: id, kind: "note",
      body: `הקובץ המצורף נמחק אוטומטית – ${days} ימים לאחר סגירת הפנייה (מדיניות שמירת קבצים).`,
    })));
    removed += ids.length;
    if (data.length < 200) break;
  }
  if (removed) await recordRepair(db, "old_files_removed", removed);
  return removed;
}

/** Files that belong to no ticket. */
async function removeOrphanFiles(db: SupabaseClient) {
  const { data, error } = await db.rpc("orphan_attachments", { p_limit: 200 });
  if (error) throw error;
  const rows = (data ?? []) as { name: string; total_files: number; total_orphans: number }[];
  if (!rows.length) return 0;
  // Most files suddenly without a ticket is not litter: more likely the tickets are missing (e.g. a partial
  // restore). Deleting cannot be undone, so leave them for a person.
  const { total_files, total_orphans } = rows[0];
  if (total_orphans > 20 && total_orphans > total_files / 2) {
    log.warn("maintenance.orphans_suspicious", { total_files, total_orphans });
    return 0;
  }
  const { error: fileError } = await db.storage.from("attachments").remove(rows.map((r) => r.name));
  if (fileError) throw fileError;
  await recordRepair(db, "orphan_files_removed", rows.length);
  return rows.length;
}

/** Short-lived logs: only minutes of the first two are ever read; the repair history is kept for 90 days. */
async function trimLogs(db: SupabaseClient) {
  const before = (days: number) => new Date(Date.now() - days * DAY).toISOString();
  const results = await Promise.all([
    db.from("submission_log").delete().lt("created_at", before(1)),
    db.from("login_failures").delete().lt("created_at", before(1)),
    db.from("system_repairs").delete().lt("created_at", before(90)),
  ]);
  const error = results.find((r) => r.error)?.error;
  if (error) throw error;
}

type Health = {
  db_bytes: number; storage_bytes: number; mail_stuck: number; mail_given_up_24h: number;
  overdue_open: number; new_unassigned_24h: number;
};

/** Tells the managers only what needs a person. Silence = all good. */
async function checkHealth(db: SupabaseClient) {
  const alerts: string[] = [];
  const { data, error } = await db.rpc("system_health");
  if (error || !data) {
    log.error("cron.system_health_failed", { error });
    alerts.push("בדיקת התקינות היומית לא הצליחה לרוץ מול מסד הנתונים.");
  } else {
    const h = data as Health;
    if (!(await handleCapacity(db, h)))
      alerts.push("המקום במערכת עומד להיגמר, ויצירת גיבוי האקסל האוטומטי נכשלה. המערכת תנסה שוב.");
    if (h.mail_given_up_24h > 0)
      alerts.push(`${h.mail_given_up_24h} מיילים לא נשלחו גם אחרי כל הניסיונות האוטומטיים. הפירוט מופיע בהיסטוריה של הפניות.`);
    if (h.mail_stuck > 0)
      alerts.push(`${h.mail_stuck} מיילים מחכים לשליחה חוזרת כבר יותר מ-6 שעות. כדאי לבדוק את "בדיקת שליחת מיילים" בהגדרות: ייתכן שסיסמת האפליקציה של תיבת הדואר בוטלה.`);
    if (h.new_unassigned_24h >= 5)
      alerts.push(`${h.new_unassigned_24h} פניות חדשות ממתינות יותר מיממה בלי שאף אחד לקח אותן.`);
    if (h.overdue_open >= 10)
      alerts.push(`${h.overdue_open} פניות פתוחות חרגו מיעד ה-SLA (משביתה או שגרתית, שעות עבודה).`);
  }
  if (alerts.length)
    await emailManagers(managersEmail({
      subject: "⚠️ מערכת הפניות: נדרשת תשומת לב", intro: "בדיקת התקינות היומית של מערכת הפניות מצאה:",
      items: alerts, link: `${site()}/admin`, linkLabel: "כניסה למערכת",
    }));
  return alerts;
}

/**
 * At 80%, 90% and 95% of the database or the file space: save everything to an Excel file and e-mail the
 * managers a link to it. The file holds personal details, so it is never attached: the link needs a
 * manager's login. Returns false when it was needed and failed, so it is tried again.
 */
async function handleCapacity(db: SupabaseClient, h: Health) {
  const dbPercent = percent(h.db_bytes, LIMITS.db);
  const filesPercent = percent(h.storage_bytes, LIMITS.storage);
  const { data: state, error } = await db.from("maintenance_state").select("level").eq("key", "capacity").maybeSingle();
  if (error) throw error;
  const handled = state?.level ?? 0;
  const { level, act } = capacityStep(Math.max(dbPercent, filesPercent), handled);
  if (act) {
    let backup;
    try {
      backup = await createBackup(db);
    } catch (err) {
      log.error("backup.failed", { error: err });
      return false;
    }
    const line = (label: string, used: number, max: number, p: number) =>
      `${label}: ${Math.round(p)}% תפוס, ${Math.round(used / MB)}MB מתוך ${Math.round(max / MB)}MB`;
    const reached = await emailManagers(managersEmail({
      subject: `⚠️ מערכת הפניות: המקום מלא ב-${Math.round(Math.max(dbPercent, filesPercent))}%`,
      intro: `המקום במערכת מתחיל להיגמר. ${backup.omitted ? "הפניות האחרונות נשמרו" : "כל המידע נשמר"} בקובץ אקסל.`,
      items: [
        line("מסד הנתונים", h.db_bytes, LIMITS.db, dbPercent),
        line("קבצים מצורפים", h.storage_bytes, LIMITS.storage, filesPercent),
        `בקובץ ${backup.tickets.toLocaleString("he-IL")} פניות, כולל התכתבויות, דירוגים וסטטיסטיקות`,
        ...(backup.omitted ? [`${backup.omitted.toLocaleString("he-IL")} הפניות הישנות ביותר לא נכנסו לקובץ, כי הוא גדול מדי`] : []),
      ],
      outro: "הקובץ מכיל פרטים אישיים ולכן נפתח רק אחרי כניסה כמנהל. הוא גיבוי ולא מפנה מקום: כדי לפנות מקום צריך להגדיל את התוכנית או לקצר את זמן שמירת הקבצים.",
      link: `${site()}/admin/backups/${backup.name}`, linkLabel: "הורדת קובץ האקסל",
    }));
    await recordRepair(db, "backup_created");
    if (!reached) log.error("backup.nobody_notified", { level });
  }
  if (level !== handled) await db.from("maintenance_state").upsert({ key: "capacity", level, ran_at: new Date().toISOString() });
  return true;
}
