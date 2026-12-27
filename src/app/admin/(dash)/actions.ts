"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { requireStaff } from "@/lib/auth";
import { CLOSING_NOTE_MIN, cancelSchema, commentSchema, ticketUpdateSchema, transferSchema } from "@/lib/validation";
import { emailRequester, emailTeam } from "@/lib/notifications";
import { log } from "@/lib/log";
import { OPEN_STATUSES, SETTABLE_STATUSES, STATUSES, URGENCY_SHORT, type Status } from "@/lib/constants";

type EventRow = {
  ticket_id: number;
  author_id: string;
  kind: string;
  body: string;
  is_public?: boolean;
};

const back = (id: number, err?: string) =>
  redirect(`/admin/tickets/${id}${err ? `?error=${encodeURIComponent(err)}` : ""}`);

/**
 * Status / urgency / assignee. "Resolved" needs a closing note and e-mails it with a rating request;
 * "waiting" e-mails the requester that we need their answer.
 */
export async function updateTicket(ticketId: number, formData: FormData) {
  const staff = await requireStaff();
  const parsed = ticketUpdateSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return back(ticketId, "נתונים לא תקינים");
  const { closing_note: closingNote, ...next } = parsed.data;

  const supabase = await createClient();
  const { data: current } = await supabase
    .from("tickets")
    .select("status, urgency, handler_id")
    .eq("id", ticketId)
    .single();
  if (!current) return back(ticketId);

  // Cancelling has its own form (mandatory reason); it can't be chosen here.
  if (next.status !== current.status && !SETTABLE_STATUSES.includes(next.status)) {
    return back(ticketId, "לביטול פנייה יש להשתמש בטופס הביטול");
  }

  // Every closed ticket must be credited to someone.
  if (next.status === "resolved" && current.status !== "resolved" && !next.handler_id) {
    return back(ticketId, "לא ניתן לסגור פנייה ללא גורם מטפל – יש לבחור גורם מטפל");
  }

  const resolving = next.status === "resolved" && current.status !== "resolved";
  if (resolving && closingNote.length < CLOSING_NOTE_MIN) {
    return back(ticketId, "לא ניתן לסגור פנייה בלי הערת סגירה – נא לכתוב מה נעשה");
  }

  const events: EventRow[] = [];
  if (current.status !== next.status)
    events.push({ ticket_id: ticketId, author_id: staff.id, kind: "status",
      body: `סטטוס שונה: ${STATUSES[current.status as Status]} ← ${STATUSES[next.status]}` });
  if (current.urgency !== next.urgency)
    events.push({ ticket_id: ticketId, author_id: staff.id, kind: "urgency",
      body: `דחיפות שונתה: ${URGENCY_SHORT[current.urgency as keyof typeof URGENCY_SHORT]} ← ${URGENCY_SHORT[next.urgency]}` });
  if (current.handler_id !== next.handler_id) {
    let name = "ללא";
    if (next.handler_id) {
      const { data: handler } = await supabase
        .from("handlers").select("full_name, active").eq("id", next.handler_id).single();
      if (!handler?.active) return back(ticketId, "גורם מטפל לא קיים");
      name = handler.full_name;
    }
    events.push({ ticket_id: ticketId, author_id: staff.id, kind: "assign", body: `גורם מטפל: ${name}` });
  }
  if (resolving)
    events.push({ ticket_id: ticketId, author_id: staff.id, kind: "resolution", body: closingNote, is_public: true });
  if (!events.length) return back(ticketId);

  // Only if nobody changed the status in the meantime: several technicians pressing the same
  // button at once must produce one change, one timeline entry and one e-mail – not one each.
  const { data: updated, error } = await supabase
    .from("tickets").update(next).eq("id", ticketId).eq("status", current.status).select("id");
  if (error) throw error;
  if (!updated?.length) return back(ticketId, "הפנייה עודכנה בינתיים על ידי מישהו אחר – הדף רוענן, נא לבדוק ולנסות שוב");
  // Every row lists is_public: a bulk insert fills a missing key with NULL, not the default.
  const { error: logError } = await supabase
    .from("ticket_events").insert(events.map((e) => ({ ...e, is_public: e.is_public ?? false })));
  if (logError) log.error("ticket.timeline_insert_failed", { ticketId, error: logError });

  if (resolving) await emailRequester(ticketId, { kind: "resolved", note: closingNote });
  else if (next.status === "waiting" && current.status !== "waiting") await emailRequester(ticketId, { kind: "waiting" });
  revalidatePath(`/admin/tickets/${ticketId}`);
  back(ticketId);
}

/** Move a ticket to another team. A note is mandatory. */
export async function transferTicket(ticketId: number, formData: FormData) {
  const staff = await requireStaff();
  const parsed = transferSchema.safeParse({ team: formData.get("team"), note: formData.get("note") });
  if (!parsed.success) return back(ticketId, parsed.error.issues[0].message);

  const supabase = await createClient();
  const [{ data: current }, { data: teams }] = await Promise.all([
    supabase.from("tickets").select("team").eq("id", ticketId).single(),
    supabase.from("teams").select("slug, name"),
  ]);
  const target = teams?.find((t) => t.slug === parsed.data.team);
  if (!current || !target || target.slug === current.team) return back(ticketId, "יש לבחור צוות אחר");
  const fromName = teams?.find((t) => t.slug === current.team)?.name ?? current.team;

  // The new team picks its own handler, so the ticket arrives unassigned.
  const { data: moved, error } = await supabase
    .from("tickets")
    .update({ team: target.slug, handler_id: null })
    .eq("id", ticketId)
    .eq("team", current.team) // a parallel transfer already moved it → do nothing twice
    .select("id");
  if (error) throw error;
  if (!moved?.length) return back(ticketId, "הפנייה עודכנה בינתיים על ידי מישהו אחר – הדף רוענן, נא לבדוק ולנסות שוב");
  await supabase.from("ticket_events").insert({
    ticket_id: ticketId,
    author_id: staff.id,
    kind: "transfer",
    body: `הפנייה הועברה מצוות ${fromName} לצוות ${target.name}.\n${parsed.data.note}`,
    is_public: true, // the requester sees why and to whom it moved
  });

  await Promise.all([
    emailTeam(ticketId, { transferredFrom: current.team }),
    emailRequester(ticketId, { kind: "transferred", teamName: target.name, note: parsed.data.note }),
  ]);
  revalidatePath("/admin");
  back(ticketId);
}

/** Cancel with a mandatory reason; the requester gets an e-mail with the reason. */
export async function cancelTicket(ticketId: number, formData: FormData) {
  const staff = await requireStaff();
  const parsed = cancelSchema.safeParse({ reason: formData.get("reason") });
  if (!parsed.success) return back(ticketId, parsed.error.issues[0].message);
  const handlerId = Number(formData.get("handler_id")) || null;
  if (!handlerId) return back(ticketId, "לא ניתן לסגור פנייה ללא גורם מטפל – יש לבחור גורם מטפל");

  const supabase = await createClient();
  const [{ data: current }, { data: handler }] = await Promise.all([
    supabase.from("tickets").select("handler_id").eq("id", ticketId).single(),
    supabase.from("handlers").select("full_name, active").eq("id", handlerId).single(),
  ]);
  if (!handler || (!handler.active && current?.handler_id !== handlerId)) return back(ticketId, "גורם מטפל לא קיים");
  const { data: done, error } = await supabase
    .from("tickets")
    .update({ status: "cancelled", cancel_reason: parsed.data.reason, handler_id: handlerId })
    .eq("id", ticketId)
    .in("status", OPEN_STATUSES) // already closed (e.g. a double click) → no second e-mail
    .select("id");
  if (error) throw error;
  if (!done?.length) return back(ticketId);
  if (current?.handler_id !== handlerId)
    await supabase.from("ticket_events").insert({
      ticket_id: ticketId, author_id: staff.id, kind: "assign", body: `גורם מטפל: ${handler.full_name}`,
    });
  await supabase.from("ticket_events").insert({
    ticket_id: ticketId,
    author_id: staff.id,
    kind: "cancel",
    body: parsed.data.reason,
    is_public: true,
  });

  await emailRequester(ticketId, { kind: "cancelled", reason: parsed.data.reason });
  revalidatePath("/admin");
  back(ticketId);
}

/** Internal note, or a public reply that is e-mailed to the requester (optionally also waiting for their answer). */
export async function addComment(ticketId: number, formData: FormData) {
  const staff = await requireStaff();
  const parsed = commentSchema.safeParse({
    body: formData.get("body"),
    is_public: formData.get("is_public") === "on",
    wait: formData.get("wait") === "on",
  });
  if (!parsed.success) return back(ticketId);

  const supabase = await createClient();
  const { error } = await supabase.from("ticket_events").insert({
    ticket_id: ticketId,
    author_id: staff.id,
    kind: parsed.data.is_public ? "reply" : "note",
    body: parsed.data.body,
    is_public: parsed.data.is_public,
  });
  if (error) throw error;

  if (parsed.data.is_public) {
    let waiting = false;
    if (parsed.data.wait) {
      const { data: before } = await supabase.from("tickets").select("status").eq("id", ticketId).single();
      const { data: moved } = await supabase
        .from("tickets").update({ status: "waiting" }).eq("id", ticketId)
        .in("status", ["new", "in_progress"]).select("id");
      if (moved?.length)
        await supabase.from("ticket_events").insert({
          ticket_id: ticketId, author_id: staff.id, kind: "status",
          body: `סטטוס שונה: ${STATUSES[(before?.status ?? "in_progress") as Status]} ← ${STATUSES.waiting}`,
        });
      waiting = !!moved?.length || before?.status === "waiting";
    } else {
      // First reply to the requester moves a new ticket into "in progress".
      await supabase.from("tickets").update({ status: "in_progress" }).eq("id", ticketId).eq("status", "new");
    }
    await emailRequester(ticketId, { kind: "reply", body: parsed.data.body, waiting });
  }
  revalidatePath(`/admin/tickets/${ticketId}`);
  back(ticketId);
}

/** The bell stops counting this ticket's messages, up to the last one that was on the screen. */
export async function markTicketRead(ticketId: number, lastEventId: number) {
  await requireStaff();
  if (!Number.isInteger(ticketId) || !Number.isInteger(lastEventId)) return;
  const supabase = await createClient();
  const { error } = await supabase.rpc("mark_ticket_read", { p_ticket: ticketId, p_event: lastEventId });
  if (error) log.error("inbox.mark_read_failed", { ticketId, error });
}

/** The bell stops showing the notice about space to this manager, until the next threshold. */
export async function markCapacityRead(level: number) {
  const staff = await requireStaff();
  if (staff.role !== "manager" || !Number.isInteger(level)) return;
  const supabase = await createClient();
  const { error } = await supabase.rpc("mark_capacity_read", { p_level: level });
  if (error) log.error("inbox.mark_capacity_read_failed", { error });
}
