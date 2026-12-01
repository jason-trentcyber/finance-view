import { getDb } from "@/server/db";
import { demoBase, isDemo, visitorStore } from "@/server/demo";

/**
 * Readiness and the deploy check: 200 once the database is open or, in the
 * demo, the shared synthetic household is loaded. `version` is the commit the
 * image was built from, which the deploy workflow compares with the commit it
 * deployed. Reports counts only, never anything about a visitor.
 */
export const dynamic = "force-dynamic";

export async function GET() {
  const headers = { "cache-control": "no-store" };
  try {
    const demo = isDemo();
    if (demo) await demoBase();
    else await getDb();
    return Response.json(
      {
        status: "ok",
        version: process.env.FV_VERSION ?? "dev",
        demo,
        ...(demo ? { visitors: visitorStore().stats() } : {}),
        memory: { rssMiB: Math.round(process.memoryUsage().rss / 1048576) },
      },
      { headers },
    );
  } catch (error) {
    console.error(error);
    return Response.json({ status: "unavailable", version: process.env.FV_VERSION ?? "dev" }, { status: 503, headers });
  }
}
