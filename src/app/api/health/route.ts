import { sql } from "drizzle-orm";
import { db } from "@/db";

export const dynamic = "force-dynamic";

/**
 * Health check for uptime monitoring (spec §15.2): "ok" when the app and its database answer.
 * Reveals no data: only the running version, so the person on call can tell which one is live.
 */
export async function GET() {
  const version = process.env.APP_VERSION ?? "dev";
  try {
    await db.execute(sql`select 1`);
    return Response.json({ status: "ok", version }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ status: "error", database: "unreachable", version }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
