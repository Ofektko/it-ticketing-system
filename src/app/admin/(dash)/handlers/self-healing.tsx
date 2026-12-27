import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { formatDate } from "@/lib/constants";
import { listBackups } from "@/lib/excel-backup";
import { repairLabel } from "@/lib/repairs";
import { MANAGEMENT_EMAILS_KEY } from "@/lib/settings";
import { createBackupNow, updateManagementEmails } from "./actions";

/** What the system repaired by itself, who gets its alerts, and the Excel backups. The page checks that the viewer is a manager. */
export async function SelfHealing({ emails }: { emails: string }) {
  const supabase = await createClient();
  const db = createAdminClient();
  const [{ data: repairs }, { data: daily }, { count: waiting }, backups] = await Promise.all([
    supabase.from("system_repairs").select("id, kind, amount, ticket_id, created_at").order("id", { ascending: false }).limit(10),
    supabase.from("maintenance_state").select("ran_at").eq("key", "daily").maybeSingle(),
    db.from("mail_outbox").select("id", { count: "exact", head: true }),
    listBackups(db),
  ]);

  return (
    <section id="self-healing" className="space-y-3">
      <div>
        <h2 className="text-lg font-bold">תיקון עצמי</h2>
        <p className="text-sm text-slate-600">
          המערכת מתאוששת לבד מתקלות נפוצות: מיילים שנכשלו נשלחים שוב, פניות נשמרות בניסיון חוזר, וקבצים מיותרים נמחקים.
          כשהמקום מגיע ל-80%, כל המידע נשמר בקובץ אקסל והמנהלים מקבלים מייל עם קישור להורדה.
        </p>
      </div>

      <div className="card space-y-3">
        <p className="text-sm text-slate-600">
          תחזוקה יומית אחרונה: <b>{formatDate(daily?.ran_at ?? null)}</b> · מיילים שמחכים לשליחה חוזרת: <b>{waiting ?? 0}</b>
        </p>
        {repairs?.length ? (
          <ul className="divide-y divide-slate-100 text-sm">
            {repairs.map((r) => (
              <li key={r.id} className="flex flex-wrap items-baseline justify-between gap-x-3 py-2">
                <span>
                  {repairLabel(r.kind)}
                  {r.ticket_id ? <> · <a href={`/admin/tickets/${r.ticket_id}`} className="text-blue-700 underline">#{r.ticket_id}</a></> : r.amount > 1 && <> · <b>{r.amount}</b></>}
                </span>
                <span className="text-xs text-slate-500">{formatDate(r.created_at)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-slate-500">עדיין לא היה מה לתקן.</p>
        )}
      </div>

      <form action={updateManagementEmails} className="card flex flex-col gap-3 sm:flex-row sm:items-end">
        <label className="flex-1 text-sm font-medium">
          מייל להתראות למנהלים
          <input name={MANAGEMENT_EMAILS_KEY} dir="ltr" maxLength={200} defaultValue={emails} className="field mt-1" aria-describedby="management-hint" />
          <span id="management-hint" className="mt-1 block text-xs font-normal text-slate-500">אפשר כמה כתובות עם פסיק ביניהן. שדה ריק: ההתראות נשלחות לכל המנהלים הפעילים.</span>
        </label>
        <button className="btn">שמירה</button>
      </form>

      <div className="card space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-semibold">גיבויי אקסל</h3>
          <form action={createBackupNow}>
            <button className="btn-secondary py-1.5 text-sm">יצירת גיבוי עכשיו</button>
          </form>
        </div>
        <p className="text-sm text-slate-600">פניות, התכתבויות, דירוגים וסטטיסטיקות. נשמרים שלושת הגיבויים האחרונים. הקובץ מכיל פרטים אישיים.</p>
        {backups.length > 0 && (
          <ul className="divide-y divide-slate-100 text-sm">
            {backups.map((b) => (
              <li key={b.name} className="flex items-baseline justify-between gap-3 py-2">
                <a href={`/admin/backups/${b.name}`} className="text-blue-700 underline">גיבוי מ-{formatDate(b.created_at)}</a>
                <span className="text-xs text-slate-500" dir="ltr">{Math.max(1, Math.round(b.bytes / 1024)).toLocaleString("he-IL")} KB</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
