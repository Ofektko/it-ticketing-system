"use server";

import { redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { OPEN_STATUSES, REPLY_LIMIT, STATUSES } from "@/lib/constants";
import { log } from "@/lib/log";
import { feedbackSchema, reopenSchema, requesterReplySchema } from "@/lib/validation";
import { emailTeam } from "@/lib/notifications";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function findTicket(token: string) {
  if (!UUID.test(token)) return null;
  const { data } = await createAdminClient()
    .from("tickets")
    .select("id, status, team, archived_at")
    .eq("tracking_token", token)
    .maybeSingle();
  return data;
}

/** Requester rates a resolved ticket (once). */
export async function submitFeedback(token: string, formData: FormData) {
  const t = await findTicket(token);
  const parsed = feedbackSchema.safeParse({
    rating: formData.get("rating"),
    feedback: formData.get("feedback") ?? undefined,
  });
  if (!t || t.status !== "resolved" || !parsed.success) redirect(`/t/${token}`);

  // Stored in ticket_feedback, which only managers can read (RLS). Not added to the
  // ticket timeline, so technicians never see ratings. Primary key ⇒ one rating per ticket.
  await createAdminClient()
    .from("ticket_feedback")
    .insert({ ticket_id: t.id, rating: parsed.data.rating, comment: parsed.data.feedback || null });
  redirect(`/t/${token}?done=feedback`);
}

export type ReplyState = { error?: string; message?: string };

/**
 * The requester answers on an open ticket. The answer goes to the timeline (and the staff bell),
 * a waiting ticket goes back to "in progress" so its clock runs again, and the team is e-mailed.
 */
export async function sendReply(token: string, _prev: ReplyState, formData: FormData): Promise<ReplyState> {
  const raw = String(formData.get("message") ?? "");
  const fail = (error: string): ReplyState => ({ error, message: raw }); // keep what they wrote
  const parsed = requesterReplySchema.safeParse({ message: raw });
  if (!parsed.success) return fail(parsed.error.issues[0].message);
  const t = await findTicket(token);
  if (!t) return fail("הפנייה לא נמצאה");
  if (!OPEN_STATUSES.includes(t.status)) return fail("הפנייה כבר נסגרה. אפשר לפתוח אותה מחדש בעמוד הזה.");

  const db = createAdminClient();
  const since = new Date(Date.now() - REPLY_LIMIT.windowMinutes * 60_000).toISOString();
  const { count } = await db
    .from("ticket_events").select("id", { count: "exact", head: true })
    .eq("ticket_id", t.id).eq("kind", "requester_reply").gte("created_at", since);
  if ((count ?? 0) >= REPLY_LIMIT.max) return fail("נשלחו הרבה תשובות בזמן קצר. נא לנסות שוב בעוד כמה דקות.");

  const { error } = await db.from("ticket_events").insert({
    ticket_id: t.id, kind: "requester_reply", body: parsed.data.message, is_public: true,
  });
  if (error) {
    log.error("ticket.requester_reply_failed", { ticketId: t.id, error });
    return fail("התשובה לא נשלחה. נא לנסות שוב.");
  }

  // The database closes the "waiting" period on this change, which restarts the clock.
  const { data: resumed, error: resumeError } = await db
    .from("tickets").update({ status: "in_progress" }).eq("id", t.id).eq("status", "waiting").select("id");
  if (resumeError) log.error("ticket.resume_failed", { ticketId: t.id, error: resumeError });
  if (resumed?.length)
    await db.from("ticket_events").insert({
      ticket_id: t.id, kind: "status", body: `סטטוס שונה: ${STATUSES.waiting} ← ${STATUSES.in_progress}`,
    });

  await emailTeam(t.id, { replied: true });
  redirect(`/t/${token}?done=reply`);
}

/** Requester reopens a cancelled or resolved ticket. */
export async function reopenTicket(token: string, formData: FormData) {
  const t = await findTicket(token);
  const parsed = reopenSchema.safeParse({ message: formData.get("message") });
  // Archived: closed over a year ago and nobody could call back, so a new request is the way.
  if (!t || t.archived_at || !["resolved", "cancelled"].includes(t.status) || !parsed.success) redirect(`/t/${token}`);

  const db = createAdminClient();
  // Only the first of several clicks reopens; the rest find it already open.
  const { data: reopened } = await db
    .from("tickets").update({ status: "new" }).eq("id", t.id).in("status", ["resolved", "cancelled"]).select("id");
  if (!reopened?.length) redirect(`/t/${token}?done=reopen`);
  await db.from("ticket_events").insert({
    ticket_id: t.id,
    kind: "reopen",
    body: parsed.data.message,
    is_public: true,
  });
  // The DB trigger snapshotted how the ticket was closed; attach the requester's reason.
  const { data: last } = await db
    .from("ticket_reopens").select("id").eq("ticket_id", t.id)
    .order("id", { ascending: false }).limit(1).maybeSingle();
  if (last) await db.from("ticket_reopens").update({ message: parsed.data.message }).eq("id", last.id);
  await emailTeam(t.id, { reopened: true });
  redirect(`/t/${token}?done=reopen`);
}
