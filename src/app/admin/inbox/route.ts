import { after } from "next/server";
import { requireStaff } from "@/lib/auth";
import { log } from "@/lib/log";
import { selfHeal } from "@/lib/maintenance";
import { createClient } from "@/lib/supabase/server";

/** For the bell in the staff header: unseen messages from requesters and, for managers, a notice that space is running out. */
export async function GET() {
  const staff = await requireStaff();
  after(selfHeal); // every open staff page asks every 30 seconds: a steady heartbeat during working hours
  const supabase = await createClient();
  const [{ data, error }, capacity] = await Promise.all([
    supabase.rpc("requester_inbox"),
    staff.role === "manager" ? supabase.rpc("capacity_notice") : { data: null, error: null },
  ]);
  if (capacity.error) log.error("inbox.capacity_failed", { error: capacity.error }); // the messages still show
  if (error) log.error("inbox.load_failed", { error });
  return Response.json(error ? { error: true } : { ...data, capacity: capacity.data }, {
    status: error ? 500 : 200,
    headers: { "cache-control": "no-store" },
  });
}
