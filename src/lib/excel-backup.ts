import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import writeExcelFile, { type Row } from "write-excel-file/node";
import { formatDate } from "./constants";
import { ExportStats, STAT_HEADER } from "./export-stats";
import { TICKET_EXPORT_HEADER, TICKET_EXPORT_SELECT, teamName, conversationCells, ticketExportRow, writtenBy, type ExportTicket } from "./ticket-export";

/**
 * Everything worth keeping, in one Excel file: the tickets with their ratings, the conversations,
 * the reopenings and the statistics. Stored in the private "backups" bucket; only the newest are kept.
 */
export const BACKUP_BUCKET = "backups";
export const BACKUP_NAME = /^backup-\d{4}-\d{2}-\d{2}-\d{6}\.xlsx$/;
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const KEEP = 3;
const PAGE = 1000;
/** Smaller: the working-hours columns are computed per ticket, and one request must stay far below the database's 8 seconds. */
const TICKET_PAGE = 400;
/**
 * The newest tickets that one file holds, far more than the expected volume. Building the file takes memory and
 * time, and without a limit a flooded system would crash exactly when it needs the backup. Whatever is left out is
 * stated in the file and in the e-mail.
 */
const MAX_TICKETS = Number(process.env.BACKUP_MAX_TICKETS) || 50_000;
/** Excel's own limit is 1,048,576 rows per sheet. */
const MAX_ROWS = 1_000_000;

const EVENT_KINDS = {
  note: "הערה פנימית", reply: "תשובת הצוות", requester_reply: "תשובת הפונה", transfer: "העברה לצוות אחר",
  cancel: "ביטול", reopen: "פתיחה מחדש", resolution: "מה נעשה",
} as const;

type Value = string | number | null | undefined;

// Characters that are not allowed in XML would make Excel call the whole file corrupt.
const clean = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "");
/** Plain values: text stays text (never a formula), whatever it starts with, and large backups need far less memory. */
const cells = (values: Value[]): Row =>
  values.map((v) => (v == null || v === "" ? null : typeof v === "number" ? v : clean(v)));
const header = (values: Value[]): Row => {
  const style = { fontWeight: "bold" as const, backgroundColor: "#ede9fe" };
  return values.map((v) => (typeof v === "number" ? { value: v, type: Number, ...style } : { value: v ?? "", type: String, ...style }));
};

/** Reads a whole table in pages, in id order. Throws on any failure: a partial backup must not look complete. */
async function eachPage<T extends Record<string, unknown>>(
  page: (after: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>, key: keyof T & string, visit: (row: T) => void, start = 0, size = PAGE,
) {
  let after = start;
  for (let seen = 0; seen < MAX_ROWS; ) {
    const { data, error } = await page(after);
    if (error) throw new Error(error.message);
    const rows = data as T[];
    rows.forEach(visit);
    seen += rows.length;
    if (rows.length < size) return;
    after = Number(rows[rows.length - 1][key]);
  }
}

async function buildWorkbook(db: SupabaseClient) {
  const startedAt = new Date().toISOString();
  const stats = new ExportStats();
  const { data: teams, error: teamsError } = await db.from("teams").select("slug, name");
  if (teamsError) throw new Error(teamsError.message);
  const names = new Map(teams.map((t) => [t.slug as string, t.name as string]));

  // Where the file starts: at the beginning, or at the oldest ticket that still fits.
  const { count: total, error: countError } = await db.from("tickets").select("id", { count: "exact", head: true });
  if (countError) throw new Error(countError.message);
  let before = 0, last = 0;
  if ((total ?? 0) > MAX_TICKETS) {
    const { data, error } = await db.from("tickets").select("id").order("id", { ascending: false }).range(MAX_TICKETS, MAX_TICKETS).single();
    if (error) throw new Error(error.message);
    before = data.id;
  }

  type Feedback = { ticket_id: number; rating: number; comment: string | null };
  const feedback = new Map<number, Feedback>();
  await eachPage<Feedback>(
    (after) => db.from("ticket_feedback").select("ticket_id, rating, comment").gt("ticket_id", after).order("ticket_id").limit(PAGE),
    "ticket_id", (f) => feedback.set(f.ticket_id, f), before,
  );

  type Ticket = ExportTicket & {
    closed_team: string | null; handling_hours: number | null; total_hours: number | null; sla_met: boolean | null; closed_handler: { full_name: string } | null;
  };
  const people = new Map<number, { row: Row; requester: string; messages: string[] }>();
  const tickets: Row[] = [header([...TICKET_EXPORT_HEADER, "זמן טיפול בשעות עבודה", "עמידה ביעד SLA", "דירוג", "משוב"])];
  await eachPage<Ticket>(
    (after) => db.from("tickets")
      .select(`${TICKET_EXPORT_SELECT}, closed_team, handling_hours, total_hours:sla_age, sla_met, closed_handler:handlers!tickets_closed_handler_id_fkey(full_name)`)
      .gt("id", after).order("id").limit(TICKET_PAGE),
    "id",
    (t) => {
      last = t.id;
      const f = feedback.get(t.id);
      stats.add({
        ...t, team_name: teamName(t), closed_team_name: t.closed_team && (names.get(t.closed_team) ?? t.closed_team),
        closed_handler: t.closed_handler?.full_name ?? null, rating: f?.rating ?? null,
      });
      const row = cells([
        ...ticketExportRow(t), t.handling_hours, t.sla_met == null ? null : t.sla_met ? "כן" : "לא", f?.rating, f?.comment,
      ]);
      tickets.push(row);
      people.set(t.id, { row, requester: t.requester_name, messages: [] });
    },
    before, TICKET_PAGE,
  );

  type Event = { id: number; ticket_id: number; kind: keyof typeof EVENT_KINDS; body: string; created_at: string; technicians: { full_name: string } | null };
  await eachPage<Event>(
    (after) => db.from("ticket_events").select("id, ticket_id, kind, body, created_at, technicians(full_name)")
      .in("kind", Object.keys(EVENT_KINDS)).gt("ticket_id", before).gt("id", after).order("id").limit(PAGE),
    "id",
    (e) => {
      const p = people.get(e.ticket_id);
      p?.messages.push(clean(`${formatDate(e.created_at)} | ${writtenBy(e.kind, e.technicians?.full_name, p.requester)} | ${EVENT_KINDS[e.kind]}:\n${e.body}`));
    },
  );
  // The whole conversation sits in the ticket's own row. One too long for a cell continues in the next column.
  let columns = 1;
  for (const { row, messages } of people.values()) {
    const parts = conversationCells(messages);
    columns = Math.max(columns, parts.length);
    row.push(...parts.map((value) => ({ value, type: String, wrap: true, alignVertical: "top" as const })));
  }
  tickets[0].push(...header(Array.from({ length: columns }, (_, i) => (i ? `המשך התכתבויות ${i + 1}` : "התכתבויות"))));

  type Reopen = { id: number; ticket_id: number; reopened_at: string; closed_at: string | null; closed_team: string | null; closed_handler_name: string | null; message: string | null };
  const reopens: Row[] = [header(["מזהה פנייה", "נפתחה מחדש", "נסגרה לפני כן", "הצוות שסגר", "הגורם שסגר", "סיבה"])];
  await eachPage<Reopen>(
    (after) => db.from("ticket_reopens").select("id, ticket_id, reopened_at, closed_at, closed_team, closed_handler_name, message")
      .gt("ticket_id", before).gt("id", after).order("id").limit(PAGE),
    "id",
    (r) => reopens.push(cells([
      r.ticket_id, formatDate(r.reopened_at), r.closed_at && formatDate(r.closed_at),
      r.closed_team && (names.get(r.closed_team) ?? r.closed_team), r.closed_handler_name, r.message,
    ])),
  );

  const omitted = Math.max(0, (total ?? 0) - (tickets.length - 1));
  const o = stats.overview();
  const day = (iso: string | null) => (iso ? formatDate(iso).split(",")[0] : "—");
  const summary: Row[] = [
    [
      { value: "סך כל הפניות בקובץ", type: String, fontWeight: "bold", fontSize: 16, backgroundColor: "#ede9fe" },
      { value: tickets.length - 1, type: Number, fontWeight: "bold", fontSize: 16, backgroundColor: "#ede9fe", align: "right" },
    ],
    cells(["הפנייה הראשונה נפתחה בתאריך", day(o.first)]),
    cells(["הפנייה האחרונה נפתחה בתאריך", day(o.last)]),
    [],
    header(["כמה פניות", ""]),
    cells(["טופלו", o.resolved]),
    cells(["בוטלו", o.cancelled]),
    cells(["משביתות, מתוך כל הפניות", o.critical]),
    cells(["נפתחו מחדש", reopens.length - 1]),
    ...(omitted ? [cells(["פניות ישנות שלא נכנסו לקובץ", omitted])] : []),
    [],
    header(["ממוצעים כלליים", ""]),
    cells(["זמן טיפול ממוצע בשעות עבודה, מלקיחה לטיפול עד סגירה", o.handling]),
    cells(["זמן כולל ממוצע בשעות עבודה, מפתיחה עד סגירה", o.total]),
    cells(["עמידה ביעד SLA באחוזים", o.sla]),
    cells(["דירוג ממוצע, מתוך 5", o.rating]),
    cells(["מספר הדירוגים", o.rated]),
    [],
    cells(["הקובץ נוצר", formatDate(new Date().toISOString())]),
  ];
  const statSheet = (sheet: string, first: string, group: Parameters<ExportStats["rows"]>[0]) => ({
    sheet, rightToLeft: true, stickyRowsCount: 1,
    // A handler closes tickets but does not open them, so the two opening columns would always be zero there.
    data: [header([first, ...STAT_HEADER]), ...stats.rows(group).map(cells), header(["סך הכול", ...stats.totals()])].map((r) => (group === "handler" ? [r[0], ...r.slice(3)] : r)),
    columns: [{ width: 28 }, ...STAT_HEADER.map((h) => ({ width: Math.max(12, h.length) }))],
  });
  const listSheet = (sheet: string, data: Row[], widths: number[]) => ({
    sheet, rightToLeft: true, stickyRowsCount: 1, data, columns: widths.map((width) => ({ width })),
  });

  const file = await writeExcelFile([
    { sheet: "סיכום", rightToLeft: true, data: summary, columns: [{ width: 52 }, { width: 26 }] },
    statSheet("לפי סוג פנייה", "סוג פנייה", "category"),
    statSheet("לפי צוות", "צוות", "team"),
    statSheet("לפי גורם מטפל", "גורם מטפל", "handler"),
    listSheet("פניות", tickets, [12, 18, 18, 20, 16, 26, 8, 14, 24, 50, 30, 14, 20, 10, 18, 30, 18, 14, 14, 8, 30, ...Array<number>(columns).fill(90)]),
    listSheet("פתיחות מחדש", reopens, [12, 18, 18, 16, 20, 60]),
  ]).toBuffer();
  return { file, tickets: tickets.length - 1, omitted, covers: { started_at: startedAt, from_ticket: before + 1, to_ticket: last } };
}

/** Builds and stores a backup, then removes the oldest ones. Returns the file name for /admin/backups/<name>. */
export async function createBackup(db: SupabaseClient) {
  const { file, tickets, omitted, covers } = await buildWorkbook(db);
  const name = `backup-${new Date().toISOString().slice(0, 19).replace("T", "-").replace(/:/g, "")}.xlsx`;
  const { error } = await db.storage.from(BACKUP_BUCKET).upload(name, file, { contentType: XLSX, upsert: true });
  if (error) throw new Error(error.message);

  const { error: rowError } = await db.from("backups").upsert({ name, ...covers });
  if (rowError) throw new Error(rowError.message);

  // A backup that details were removed on the strength of is their only copy here: it always stays.
  const { data: used } = await db.from("backups").select("name").not("used_at", "is", null);
  if (used) {
    const keep = new Set(used.map((b) => b.name));
    const old = (await listBackups(db)).slice(KEEP).map((b) => b.name).filter((n) => !keep.has(n));
    if (old.length) {
      await db.storage.from(BACKUP_BUCKET).remove(old);
      await db.from("backups").delete().in("name", old);
    }
  }
  return { name, tickets, omitted };
}

/** Newest first. */
export async function listBackups(db: SupabaseClient) {
  const { data } = await db.storage.from(BACKUP_BUCKET).list("", { limit: 100, sortBy: { column: "name", order: "desc" } });
  return (data ?? [])
    .filter((f) => BACKUP_NAME.test(f.name))
    .map((f) => ({ name: f.name, created_at: f.created_at, bytes: Number(f.metadata?.size ?? 0) }));
}
