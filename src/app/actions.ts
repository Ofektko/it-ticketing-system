"use server";

import { detectWorkStopped } from "@/lib/critical";
import { parseDetails } from "@/lib/details";
import { CRITICAL_CATEGORIES } from "@/lib/constants";
import { randomUUID } from "node:crypto";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { makeTicketSchema, fieldErrors } from "@/lib/validation";
import { clientIpHash, checkAndRecord } from "@/lib/rate-limit";
import { emailRequester, emailTeam } from "@/lib/notifications";
import { ATTACHMENT_MAX_BYTES, ATTACHMENT_TYPES, RATE_LIMIT } from "@/lib/constants";
import { ORG } from "@/lib/org";
import { approverLabel, getMoveApprover } from "@/lib/settings";
import { log } from "@/lib/log";
import { contentMatchesType } from "@/lib/file-type";
import { selfHeal } from "@/lib/maintenance";
import { recordRepair } from "@/lib/repairs";
import { withRetry } from "@/lib/retry";

export type SubmitState = {
  message?: string;
  errors?: Record<string, string>;
  values?: Record<string, string>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "application/pdf": "pdf",
};

export async function submitTicket(_prev: SubmitState, formData: FormData): Promise<SubmitState> {
  const raw = Object.fromEntries(
    [...formData.entries()].filter(([, v]) => typeof v === "string"),
  ) as Record<string, string>;

  // Honeypot: real users never see or fill this field.
  if (raw.website) return { message: "הבקשה נדחתה." };

  const parsed = makeTicketSchema(ORG.floors).safeParse(raw);
  // Extra fields of the chosen request type (network, site, hierarchy…), checked together with the rest.
  const extra = parseDetails(raw.category ?? "", raw);
  if (!parsed.success || Object.keys(extra.errors).length) {
    const errors = { ...extra.errors, ...(parsed.success ? {} : fieldErrors(parsed.error)) };
    return { errors, values: raw, message: "נא לתקן את השדות המסומנים." };
  }

  const file = formData.get("attachment");
  const hasFile = file instanceof File && file.size > 0;
  if (hasFile) {
    if (file.size > ATTACHMENT_MAX_BYTES)
      return { errors: { attachment: "הקובץ גדול מ-5MB" }, values: raw, message: "נא לתקן את השדות המסומנים." };
    if (!ATTACHMENT_TYPES.includes(file.type))
      return { errors: { attachment: "ניתן לצרף תמונה או PDF בלבד" }, values: raw, message: "נא לתקן את השדות המסומנים." };
    if (!(await contentMatchesType(file))) {
      log.warn("ticket.attachment_type_mismatch", { claimed: file.type });
      return { errors: { attachment: "הקובץ פגום או שאינו באמת תמונה / PDF" }, values: raw, message: "נא לתקן את השדות המסומנים." };
    }
  }

  // Workstation moves need prior approval, and the approval itself attached as proof.
  const isMove = parsed.data.category === "workstation_move";
  if (isMove) {
    const errors: Record<string, string> = {};
    if (raw.move_approved !== "yes") errors.category = "העברת עמדות מחייבת אישור מקדים";
    if (!hasFile) errors.attachment = "יש לצרף את האישור להעברת העמדות";
    if (Object.keys(errors).length) return { errors, values: raw, message: "נא לתקן את השדות המסומנים." };
  }

  const db = createAdminClient();

  // If the anti-spam check itself can't reach the database, don't block a real user on it.
  const allowed = await checkAndRecord(db, await clientIpHash()).catch((error) => {
    log.warn("rate_limit.check_failed", { error });
    return true;
  });
  if (!allowed) {
    log.warn("rate_limit.blocked");
    return {
      values: raw,
      message: `נשלחו יותר מ-${RATE_LIMIT.max} פניות ב-${RATE_LIMIT.windowMinutes} הדקות האחרונות מהרשת שלכם. נסו שוב בעוד כמה דקות.`,
    };
  }

  let attachment_path: string | null = null;
  if (hasFile) {
    attachment_path = `${new Date().toISOString().slice(0, 7)}/${randomUUID()}.${EXT[file.type]}`;
    const path = attachment_path;
    // upsert: a first try that did arrive, but whose answer was lost, must not fail the second one.
    const { error } = await withRetry(
      () => db.storage.from("attachments").upload(path, file, { contentType: file.type, upsert: true }), { tries: 2 });
    if (error) {
      log.error("ticket.upload_failed", { error });
      // The approval is the point of a move request. Any other ticket matters more than its picture.
      if (isMove) return { values: raw, message: "העלאת הקובץ נכשלה. נסו שוב בעוד כמה דקות." };
      attachment_path = null;
    }
  }
  const fileLost = hasFile && !attachment_path;

  const workStopped = detectWorkStopped(`${parsed.data.category_other ?? ""} ${parsed.data.description}`);

  // The form sends one id per request, which becomes the tracking link. Sending the same request again
  // (a lost answer, a double click, a page that recovered from an error) therefore finds the first ticket.
  const token = UUID.test(raw.submission_id ?? "") ? raw.submission_id.toLowerCase() : randomUUID();

  // The team is chosen by a database trigger from the request type (category_routing).
  const save = (tracking_token: string) => withRetry(() => db
    .from("tickets")
    .insert({
      ...parsed.data,
      tracking_token,
      attachment_path,
      details: extra.details,
      work_stopped: workStopped,
      // Critical = work-stopping: detected from the text, or a request type that stops work by definition.
      urgency: workStopped || CRITICAL_CATEGORIES.includes(parsed.data.category) ? "critical" : "normal",
    })
    .select("id, tracking_token, team, urgency")
    .single());

  let { data: ticket, error, attempts } = await save(token);
  if (error?.code === "23505") {
    const { data: first } = await db
      .from("tickets").select("id, tracking_token, team, urgency, requester_name, category, description")
      .eq("tracking_token", token).maybeSingle();
    const same = first && first.requester_name === parsed.data.requester_name
      && first.category === parsed.data.category && first.description === parsed.data.description;
    if (same && attempts === 1) {
      // Already saved by an earlier request, which also sent the e-mails.
      log.info("ticket.duplicate_ignored", { id: first.id });
      const unused = attachment_path;
      if (unused) after(async () => void (await db.storage.from("attachments").remove([unused])));
      redirect(`/t/${first.tracking_token}?new=1`);
    }
    // Saved by our own first try, whose answer was lost: carry on. Otherwise the browser brought back an
    // old form (the "back" button) and this is a new request, which needs its own ticket.
    if (same) [ticket, error] = [first, null];
    else ({ data: ticket, error, attempts } = await save(randomUUID()));
  }

  if (error || !ticket) {
    const unused = attachment_path;
    if (unused) after(async () => void (await db.storage.from("attachments").remove([unused])));
    log.error("ticket.insert_failed", { category: parsed.data.category, error });
    // Everything the user typed stays in the form; say plainly what to do.
    return { values: raw, message: "המערכת לא זמינה כרגע והפנייה לא נשמרה. הפרטים שמילאת נשארו בטופס – נסו לשלוח שוב בעוד כמה דקות. בתקלה דחופה פנו טלפונית לצוות ה-IT." };
  }

  log.info("ticket.created", { id: ticket.id, team: ticket.team, urgency: ticket.urgency, category: parsed.data.category, attachment: hasFile });

  if (isMove) {
    await db.from("ticket_events").insert({
      ticket_id: ticket.id,
      kind: "note",
      body: `המשתמש הצהיר שקיבל אישור מקדים להעברת העמדות מ${approverLabel(await getMoveApprover())} וצירף אישור.`,
    });
  }

  if (fileLost)
    await db.from("ticket_events").insert({
      ticket_id: ticket.id, kind: "note", body: "המשתמש צירף קובץ, אבל ההעלאה נכשלה והפנייה נשמרה בלעדיו. אם הקובץ נחוץ, יש לבקש אותו מהמשתמש.",
    });

  // Non-blocking: the employee sees the confirmation page immediately.
  const { id } = ticket;
  after(async () => {
    await Promise.all([emailRequester(id, { kind: "received" }), emailTeam(id)]);
    if (attempts > 1) await recordRepair(db, "ticket_saved_on_retry", 1, id);
    if (fileLost) await recordRepair(db, "ticket_saved_without_file", 1, id);
    await selfHeal();
  });

  redirect(`/t/${ticket.tracking_token}?new=1${fileLost ? "&file=failed" : ""}`);
}
