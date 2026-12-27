import { detailRows } from "./details";
import { categoryLabel, formatDate, STATUSES, URGENCY_SHORT, type Status, type Urgency } from "./constants";

/** One definition of the exported ticket columns, for the CSV download and the Excel backup. */

export const TICKET_EXPORT_SELECT =
  "id, created_at, updated_at, requester_name, requester_phone, requester_email, floor, room, category, category_other, description, details, team, urgency, status, cancel_reason, resolved_at, closed_at, handler:handlers!tickets_handler_id_fkey(full_name), teams!tickets_team_fkey(name)";

export type ExportTicket = {
  id: number; created_at: string; updated_at: string;
  requester_name: string; requester_phone: string; requester_email: string | null; floor: string; room: string;
  category: string; category_other: string | null; description: string; details: unknown;
  team: string; urgency: string; status: string; cancel_reason: string | null; closed_at: string | null;
  handler: unknown; teams: unknown;
};

export const TICKET_EXPORT_HEADER = [
  "מזהה פנייה", "תאריך פתיחה", "תאריך עדכון אחרון", "שם מלא", "טלפון", "מייל", "קומה", "חדר או אזור", "נושא הפנייה", "תיאור",
  "פרטים נוספים", "צוות מטפל", "גורם מטפל", "דחיפות", "סטטוס", "סיבת ביטול", "תאריך סגירה",
];

export const teamName = (t: ExportTicket) => (t.teams as { name: string } | null)?.name ?? t.team;

export function ticketExportRow(t: ExportTicket): (string | number | null)[] {
  return [
    t.id, formatDate(t.created_at), formatDate(t.updated_at),
    t.requester_name, t.requester_phone, t.requester_email, t.floor, t.room,
    categoryLabel(t.category, t.category_other), t.description,
    detailRows(t.details).map(([k, v]) => `${k}: ${v}`).join(" | "),
    teamName(t), (t.handler as { full_name: string } | null)?.full_name ?? null,
    URGENCY_SHORT[t.urgency as Urgency], STATUSES[t.status as Status], t.cancel_reason,
    t.closed_at && formatDate(t.closed_at),
  ];
}
