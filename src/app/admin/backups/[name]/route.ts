import { after } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireStaff } from "@/lib/auth";
import { BACKUP_BUCKET, BACKUP_NAME } from "@/lib/excel-backup";
import { log } from "@/lib/log";
import { archiveOldTickets } from "@/lib/maintenance";

/** Downloads an Excel backup. It holds personal details and ratings, so managers only. */
export async function GET(_request: Request, { params }: RouteContext<"/admin/backups/[name]">) {
  const staff = await requireStaff();
  const { name } = await params;
  if (staff.role !== "manager" || !BACKUP_NAME.test(name)) return new Response("Not found", { status: 404 });

  // The bucket has no access policy on purpose; the role was checked above. The link lives for one minute.
  const db = createAdminClient();
  const { data, error } = await db.storage.from(BACKUP_BUCKET).createSignedUrl(name, 60, { download: name });
  if (error) {
    log.warn("backup.download_failed", { error });
    return new Response("Not found", { status: 404 });
  }
  log.info("backup.downloaded", { by: staff.id });
  await db.from("backups").update({ downloaded_at: new Date().toISOString() }).eq("name", name);
  after(archiveOldTickets); // does something only when the database is almost full
  return new Response(null, { status: 302, headers: { Location: data.signedUrl, "Cache-Control": "no-store" } });
}
