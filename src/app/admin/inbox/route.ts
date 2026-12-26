import { requireStaff } from "@/lib/auth";
import { log } from "@/lib/log";
import { createClient } from "@/lib/supabase/server";

/** Unseen messages from requesters, for the bell in the staff header. */
export async function GET() {
  await requireStaff();
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("requester_inbox");
  if (error) log.error("inbox.load_failed", { error });
  return Response.json(error ? { error: true } : data, {
    status: error ? 500 : 200,
    headers: { "cache-control": "no-store" },
  });
}
