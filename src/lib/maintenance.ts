import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "./supabase/admin";
import { CAPACITY_LEVELS, FILES_TARGET, LIMITS, MB, capacityStep, percent } from "./capacity";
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
    ticket_id: id, kind: "status", body: `סטטוס שונה אוטומטית אחרי תשובת המשתמש: ${STATUSES.waiting} ← ${STATUSES.in_progress}`,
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
  await step("archive", archiveOldTickets, undefined);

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

    await deleteFiles(db, data, `הקובץ המצורף נמחק אוטומטית – ${days} ימים לאחר סגירת הפנייה (מדיניות שמירת קבצים).`);
    removed += data.length;
    if (data.length < 200) break;
  }
  if (removed) await recordRepair(db, "old_files_removed", removed);
  return removed;
}

async function deleteFiles(db: SupabaseClient, rows: { id: number; attachment_path: string | null }[], note: string) {
  const { error: fileError } = await db.storage.from("attachments").remove(rows.map((t) => t.attachment_path!));
  if (fileError) throw fileError;
  const ids = rows.map((t) => t.id);
  // If this fails the files are already gone, and the next run finishes the same tickets.
  const { error } = await db.from("tickets").update({ attachment_path: null }).in("id", ids);
  if (error) throw error;
  await db.from("ticket_events").insert(ids.map((id) => ({ ticket_id: id, kind: "note", body: note })));
}

/** The file space is almost full: files of closed tickets go, the longest closed first, only as many as needed. */
async function makeRoomForFiles(db: SupabaseClient, used: number) {
  let excess = used - (LIMITS.storage * FILES_TARGET) / 100;
  let removed = 0;
  for (let batch = 0; batch < 10 && excess > 0; batch++) {
    const { data, error } = await db.rpc("removable_files", { p_limit: 200 });
    if (error) throw error;
    const files: { id: number; attachment_path: string; bytes: number }[] = [];
    for (const f of (data ?? []) as typeof files) {
      if (excess <= 0) break;
      files.push(f);
      excess -= f.bytes;
    }
    if (!files.length) break;
    await deleteFiles(db, files, "הקובץ המצורף נמחק אוטומטית, כי המקום לקבצים עמד להיגמר.");
    removed += files.length;
  }
  if (removed) await recordRepair(db, "files_removed_for_space", removed);
  return removed;
}

/**
 * The database is almost full: the details of tickets closed over a year ago go, but only those that are in
 * a backup a manager downloaded (archive_tickets checks). Runs daily and right after a download.
 * Postgres reuses the freed space, so the database stops growing but its measured size hardly drops.
 */
export async function archiveOldTickets() {
  const db = createAdminClient();
  const { data: h, error } = await db.rpc("system_health");
  if (error) return log.error("archive.health_failed", { error });
  if (percent((h as Health).db_bytes, LIMITS.db) < CAPACITY_LEVELS[0]) return;
  let total = 0;
  for (let batch = 0; batch < 40; batch++) {
    const { data, error: batchError } = await db.rpc("archive_tickets", { p_limit: 250 });
    if (batchError) {
      log.error("archive.failed", { error: batchError });
      break;
    }
    total += data as number;
    if (!data) break;
  }
  if (total) await recordRepair(db, "tickets_archived", total);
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
 * From 80% of the file space: make room (makeRoomForFiles).
 * At 80%, 90% and 95% of the database or the file space: save everything to an Excel file and e-mail the
 * managers a link to it. The file holds personal details, so it is never attached: the link needs a
 * manager's login. The managers' bell says it too, whatever happens to the e-mail. Returns false when it was needed and failed, so it is tried again.
 */
async function handleCapacity(db: SupabaseClient, h: Health) {
  const dbPercent = percent(h.db_bytes, LIMITS.db);
  const filesPercent = percent(h.storage_bytes, LIMITS.storage);
  const { data: state, error } = await db.from("maintenance_state").select("level").eq("key", "capacity").maybeSingle();
  if (error) throw error;
  const handled = state?.level ?? 0;
  const removed = filesPercent >= CAPACITY_LEVELS[0] ? await makeRoomForFiles(db, h.storage_bytes) : 0;
  const { level, act } = capacityStep(Math.max(dbPercent, filesPercent), handled);
  if (act) {
    const saved = await saveAndTellManagers(db, h, level, removed);
    if (!saved) return false;
    await recordRepair(db, "backup_created");
    if (!saved.mailed) log.error("backup.nobody_notified", { level });
  }
  if (!level && handled) {
    const { error: clearError } = await db.from("capacity_notices").delete().gt("level", 0);
    if (clearError) throw clearError; // the level stays, so the next run clears again
  }
  if (level !== handled) await db.from("maintenance_state").upsert({ key: "capacity", level, ran_at: new Date().toISOString() });
  return true;
}

/**
 * The Excel file, the notice in the managers' bell and the e-mail with the link. Null when the file failed.
 * Level 0 is a test: the same three steps, marked as a test. It deletes nothing and changes no threshold.
 */
async function saveAndTellManagers(db: SupabaseClient, h: Health, level: number, removed = 0) {
  const dbPercent = percent(h.db_bytes, LIMITS.db);
  const filesPercent = percent(h.storage_bytes, LIMITS.storage);
  const fullest = Math.max(dbPercent, filesPercent);
  const notify = async (name: string | null) => {
    const { error } = await db.from("capacity_notices").upsert(
      { level, used_percent: Math.floor(fullest), backup: name },
      { ignoreDuplicates: !name }, // a failed try does not replace an earlier notice
    );
    if (error) log.error("capacity.notice_failed", { level, error });
    return !error;
  };

  let backup;
  try {
    backup = await createBackup(db);
  } catch (err) {
    log.error("backup.failed", { error: err });
    if (level) await notify(null);
    return null;
  }
  const inBell = await notify(backup.name);
  const line = (label: string, used: number, max: number, p: number) =>
    `${label}: ${Math.round(p)}% תפוס, ${Math.round(used / MB)}MB מתוך ${Math.round(max / MB)}MB`;
  const mailed = await emailManagers(managersEmail({
    subject: level ? `⚠️ מערכת הפניות: המקום מלא ב-${Math.round(fullest)}%` : "🧪 בדיקה: התראת מקום במערכת הפניות",
    intro: level
      ? `המקום במערכת מתחיל להיגמר. ${backup.omitted ? "הפניות האחרונות נשמרו" : "כל המידע נשמר"} בקובץ אקסל.`
      : "זו בדיקה שהופעלה מההגדרות, ושום דבר לא נמחק. מייל דומה יישלח כשהמקום יגיע ל-80%, ל-90% ול-95%.",
    items: [
      line("מסד הנתונים", h.db_bytes, LIMITS.db, dbPercent),
      line("קבצים מצורפים", h.storage_bytes, LIMITS.storage, filesPercent),
      `בקובץ ${backup.tickets.toLocaleString("he-IL")} פניות, כולל התכתבויות, דירוגים וסטטיסטיקות`,
      ...(removed ? [`${removed.toLocaleString("he-IL")} קבצים מצורפים של פניות סגורות נמחקו כדי לפנות מקום, מהישן לחדש`] : []),
      ...(backup.omitted ? [`${backup.omitted.toLocaleString("he-IL")} הפניות הישנות ביותר לא נכנסו לקובץ, כי הוא גדול מדי`] : []),
    ],
    outro: "הקובץ מכיל פרטים אישיים ולכן נפתח רק אחרי כניסה כמנהל. " + (level && dbPercent >= CAPACITY_LEVELS[0]
      ? "כדי לפנות מקום, אחרי שתורידו אותו יימחקו מהאתר התיאורים, ההתכתבויות ופרטי הפונים של פניות שנסגרו לפני יותר משנה. הסטטיסטיקה לא תשתנה. כדאי לשמור את הקובץ במקום בטוח."
      : ""),
    link: `${site()}/admin/backups/${backup.name}`, linkLabel: "הורדת קובץ האקסל",
  }));
  return { mailed, inBell, tickets: backup.tickets };
}

/** A manager checks from Settings that the file, the bell and the e-mail all work, long before space runs out. */
export async function testCapacityAlert() {
  const db = createAdminClient();
  const { data, error } = await db.rpc("system_health");
  if (error) throw error;
  // A new test is news again to managers who saw the last one.
  const { error: clearError } = await db.from("capacity_notices").delete().eq("level", 0);
  if (clearError) throw clearError;
  return saveAndTellManagers(db, data as Health, 0);
}
