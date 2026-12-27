import { timingSafeEqual } from "node:crypto";
import { runMaintenance } from "@/lib/maintenance";
import { resendFailedMail } from "@/lib/notifications";

/** Building the Excel backup of a full database takes longer than an ordinary request. */
export const maxDuration = 300;

/**
 * Daily housekeeping, called by Vercel Cron (see vercel.json). What it does is in src/lib/maintenance.ts
 * and docs/self-healing.md. Being a daily database query, it also stops the free project from pausing
 * after a week without traffic (e.g. during holidays). A missed run is made up by selfHeal().
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  const auth = request.headers.get("authorization") ?? "";
  const expected = `Bearer ${secret}`;
  if (!secret || auth.length !== expected.length || !timingSafeEqual(Buffer.from(auth), Buffer.from(expected))) {
    return new Response("Unauthorized", { status: 401 });
  }

  await resendFailedMail();
  const result = await runMaintenance();
  return Response.json(result, { status: result.ok ? 200 : 500 });
}
