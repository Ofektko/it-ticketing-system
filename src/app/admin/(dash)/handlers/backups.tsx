import { createAdminClient } from "@/lib/supabase/admin";
import { PendingButton } from "@/components/pending-button";
import { formatDate } from "@/lib/constants";
import { listBackups } from "@/lib/excel-backup";
import { MANAGEMENT_EMAILS_KEY } from "@/lib/settings";
import { createBackupNow, testAlerts, updateManagementEmails } from "./actions";

/** Who gets the managers' alerts, and the Excel backups. The page checks that the viewer is a manager. */
export async function BackupsAndAlerts({ emails }: { emails: string }) {
  const backups = await listBackups(createAdminClient());
  return (
    <section id="backups" className="scroll-mt-20 space-y-3">
      <div>
        <h2 className="text-lg font-bold">גיבוי והתראות</h2>
        <p className="text-sm text-slate-600">
          כשהמקום מגיע ל-80%, ל-90% ול-95%, כל המידע נשמר בקובץ אקסל, והמנהלים מקבלים התראה בפעמון ומייל עם קישור להורדה. מיילים נוספים יישלחו רק כשצריך לטפל במשהו.
        </p>
      </div>

      <form action={updateManagementEmails} className="card flex flex-col gap-3 sm:flex-row sm:items-end">
        <label className="flex-1 text-sm font-medium">
          מייל להתראות למנהלים
          <input name={MANAGEMENT_EMAILS_KEY} dir="ltr" maxLength={200} defaultValue={emails} className="field mt-1" aria-describedby="management-hint" />
          <span id="management-hint" className="mt-1 block text-xs font-normal text-slate-500">אפשר כמה כתובות עם פסיק ביניהן. שדה ריק: ההתראות נשלחות לכל המנהלים הפעילים.</span>
        </label>
        <button className="btn">שמירה</button>
      </form>

      <form action={testAlerts} className="card flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="font-semibold">בדיקת ההתראות</h3>
          <p className="text-sm text-slate-600">יוצרת קובץ אקסל, שולחת מייל למנהלים ומציגה התראה בפעמון, הכול מסומן כבדיקה. שום דבר לא נמחק.</p>
        </div>
        <PendingButton pending="הבדיקה רצה…">הפעלת בדיקה</PendingButton>
      </form>

      <div className="card space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-semibold">גיבויי אקסל</h3>
          <form action={createBackupNow}>
            <PendingButton pending="הגיבוי נוצר…">יצירת גיבוי עכשיו</PendingButton>
          </form>
        </div>
        <p className="text-sm text-slate-600">פניות, התכתבויות, דירוגים וסטטיסטיקות. הקובץ מכיל פרטים אישיים.</p>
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
