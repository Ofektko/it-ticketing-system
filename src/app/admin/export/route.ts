import { createClient } from "@/lib/supabase/server";
import { requireStaff } from "@/lib/auth";
import { TICKET_EXPORT_HEADER, TICKET_EXPORT_SELECT, ticketExportRow, type ExportTicket } from "@/lib/ticket-export";

/** CSV export (UTF-8 with BOM so Excel shows Hebrew correctly). */
export async function GET() {
  const staff = await requireStaff();
  const isManager = staff.role === "manager";
  const supabase = await createClient();
  // Paged: the API returns at most 1,000 rows per request, so a single query would silently cut the file.
  const data: ExportTicket[] = [];
  for (let from = 0; ; from += 1000) {
    const { data: page, error } = await supabase
      .from("tickets")
      .select(TICKET_EXPORT_SELECT)
      .order("id", { ascending: false })
      .range(from, from + 999);
    if (error) return new Response("Export failed", { status: 500 });
    data.push(...(page ?? []));
    if (!page || page.length < 1000) break;
  }

  // Ratings are included only for managers (and RLS returns nothing to others anyway).
  const feedback = new Map<number, { rating: number; comment: string | null }>();
  if (isManager) {
    const { data: fb } = await supabase.from("ticket_feedback").select("ticket_id, rating, comment").range(0, 99999);
    for (const f of fb ?? []) feedback.set(f.ticket_id, f);
  }

  const esc = (v: unknown) => {
    const s = v == null ? "" : String(v);
    // Quote everything; neutralise spreadsheet formula injection.
    return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
  };
  const header = [...TICKET_EXPORT_HEADER, ...(isManager ? ["דירוג", "משוב"] : [])];
  const rows = data.map((t) => [
    ...ticketExportRow(t),
    ...(isManager ? [feedback.get(t.id)?.rating, feedback.get(t.id)?.comment] : []),
  ]);
  const csv = "\ufeff" + [header, ...rows].map((r) => r.map(esc).join(",")).join("\r\n");

  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="tickets-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
