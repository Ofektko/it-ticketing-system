"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { requireStaff } from "@/lib/auth";
import { handlerNameSchema, managementEmailsSchema, moveApproverSchema, slaTargetsSchema, teamContactSchema, testEmailSchema } from "@/lib/validation";
import { log } from "@/lib/log";
import { SLA_CLASS_ROW, type SlaClass } from "@/lib/sla";
import { sendMail } from "@/lib/mail";
import { MANAGEMENT_EMAILS_KEY } from "@/lib/settings";
import { createAdminClient } from "@/lib/supabase/admin";
import { createBackup } from "@/lib/excel-backup";
import { testCapacityAlert } from "@/lib/maintenance";

const back = (err?: string, ok?: string) =>
  redirect(`/admin/handlers${err ? `?error=${encodeURIComponent(err)}` : ok ? `?ok=${encodeURIComponent(ok)}` : ""}`);

async function requireManager() {
  const staff = await requireStaff();
  if (staff.role !== "manager") redirect("/admin");
}

export async function addHandler(formData: FormData) {
  await requireManager();
  const parsed = handlerNameSchema.safeParse({ full_name: formData.get("full_name") });
  if (!parsed.success) return back(parsed.error.issues[0].message);

  const supabase = await createClient();
  const { error } = await supabase.from("handlers").insert(parsed.data);
  if (error) return back(error.code === "23505" ? "השם כבר קיים ברשימה" : "השמירה נכשלה");
  revalidatePath("/admin", "layout");
  back();
}

/** Deactivate instead of delete, so closed tickets keep their handler for statistics. */
export async function setHandlerActive(id: number, active: boolean) {
  await requireManager();
  const supabase = await createClient();
  const { error } = await supabase.from("handlers").update({ active }).eq("id", id);
  if (error) return back("השמירה נכשלה");
  revalidatePath("/admin", "layout");
  back();
}

/** Contact details shown to requesters on the tracking page. */
export async function updateTeamContact(slug: string, formData: FormData) {
  await requireManager();
  const parsed = teamContactSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return back(parsed.error.issues[0].message);

  const supabase = await createClient();
  const { error } = await supabase.from("teams").update(parsed.data).eq("slug", slug);
  if (error) return back("השמירה נכשלה");
  back(undefined, "פרטי הקשר נשמרו");
}

export async function renameHandler(id: number, formData: FormData) {
  await requireManager();
  const parsed = handlerNameSchema.safeParse({ full_name: formData.get("full_name") });
  if (!parsed.success) return back(parsed.error.issues[0].message);

  const supabase = await createClient();
  const { error } = await supabase.from("handlers").update(parsed.data).eq("id", id);
  if (error) return back(error.code === "23505" ? "השם כבר קיים ברשימה" : "השמירה נכשלה");
  revalidatePath("/admin", "layout");
  back(undefined, "השם עודכן");
}

/** Permanent removal. Tickets that referenced the name stay, without a handler. */
export async function deleteHandler(id: number) {
  await requireManager();
  const supabase = await createClient();
  const { error } = await supabase.from("handlers").delete().eq("id", id);
  if (error) return back("המחיקה נכשלה");
  revalidatePath("/admin", "layout");
  back(undefined, "השם הוסר מהרשימה");
}

/** Who pre-approves workstation moves – shown to requesters in the request form. */
export async function updateMoveApprover(formData: FormData) {
  await requireManager();
  const parsed = moveApproverSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return back(parsed.error.issues[0].message);

  const supabase = await createClient();
  const rows = Object.entries(parsed.data).map(([key, value]) => ({ key, value, updated_at: new Date().toISOString() }));
  const { error } = await supabase.from("org_settings").upsert(rows);
  if (error) return back("השמירה נכשלה");
  revalidatePath("/", "layout");
  back(undefined, "פרטי הגורם המאשר נשמרו");
}

/** Who gets the managers' alerts and the link to the automatic backup. Empty: every active manager. */
export async function updateManagementEmails(formData: FormData) {
  await requireManager();
  const parsed = managementEmailsSchema.safeParse(formData.get(MANAGEMENT_EMAILS_KEY) ?? "");
  if (!parsed.success) return back(parsed.error.issues[0].message);

  const supabase = await createClient();
  const { error } = await supabase.from("org_settings")
    .upsert({ key: MANAGEMENT_EMAILS_KEY, value: parsed.data, updated_at: new Date().toISOString() });
  if (error) return back("השמירה נכשלה");
  back(undefined, "כתובות ההתראות נשמרו");
}

/** The same file the system makes by itself when space runs out. */
export async function createBackupNow() {
  await requireManager();
  let tickets: number;
  try {
    ({ tickets } = await createBackup(createAdminClient()));
  } catch (error) {
    log.error("backup.failed", { error });
    return back("יצירת הגיבוי נכשלה. נסו שוב בעוד כמה דקות");
  }
  back(undefined, `הגיבוי נוצר: ${tickets.toLocaleString("he-IL")} פניות. להורדה: תחת "גיבויי אקסל"`);
}

/** Runs the real space alert, marked as a test: Excel file, bell and e-mail. Deletes nothing. */
export async function testAlerts() {
  await requireManager();
  let result: Awaited<ReturnType<typeof testCapacityAlert>> = null;
  try {
    result = await testCapacityAlert();
  } catch (error) {
    log.error("capacity.test_failed", { error });
  }
  if (!result) return back("הבדיקה נכשלה: קובץ האקסל לא נוצר. נסו שוב בעוד כמה דקות");
  const failed = [!result.inBell && "ההתראה בפעמון", !result.mailed && "שליחת המייל"].filter(Boolean);
  if (failed.length) return back(`קובץ האקסל נוצר, אבל נכשלה ${failed.join(" וגם ")}`);
  back(undefined, `הבדיקה הופעלה: נוצר קובץ אקסל עם ${result.tickets.toLocaleString("he-IL")} פניות, נשלח מייל למנהלים, ותוך חצי דקה תופיע התראה בפעמון`);
}

/** SLA targets (working hours) for work-stopping and routine tickets – drives "overdue" in the queue, the dashboard and analytics. */
export async function updateSlaTargets(formData: FormData) {
  await requireManager();
  const parsed = slaTargetsSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return back(parsed.error.issues[0].message);

  const supabase = await createClient();
  const updated_at = new Date().toISOString();
  const results = await Promise.all(
    Object.entries(parsed.data).map(([cls, hours]) =>
      supabase.from("sla_targets").update({ hours, updated_at }).eq("urgency", SLA_CLASS_ROW[cls as SlaClass]).select("urgency"),
    ),
  );
  if (results.some((r) => r.error || !r.data?.length)) {
    log.error("settings.sla_targets_failed", { errors: results.map((r) => r.error?.code).filter(Boolean) });
    return back("השמירה נכשלה");
  }
  log.info("settings.sla_targets_updated", parsed.data);
  revalidatePath("/admin", "layout");
  back(undefined, "יעדי ה-SLA נשמרו");
}

/** Sends a one-off e-mail so a manager can check delivery end to end (spam folder included). */
export async function sendTestEmail(formData: FormData) {
  await requireManager();
  const parsed = testEmailSchema.safeParse({ to: formData.get("to") });
  if (!parsed.success) return back("כתובת מייל לא תקינה");

  const res = await sendMail(
    parsed.data.to,
    "בדיקת שליחת מייל ממערכת הפניות",
    `<div dir="rtl" style="font-family:Arial,sans-serif">אם הגעת לכאן – המיילים מהמערכת נשלחים תקין.</div>`,
    "אם הגעת לכאן – המיילים מהמערכת נשלחים תקין.",
  );
  if (!res.ok) return back(`השליחה נכשלה: ${res.error}`);
  if (res.skipped) return back("לא נשלח: שרת הדואר (SMTP) לא מוגדר בשרת");
  back(undefined, `מייל בדיקה נשלח אל ${parsed.data.to}. אם לא הגיע תוך דקה – בדקו בספאם ובקידומי מכירות.`);
}
