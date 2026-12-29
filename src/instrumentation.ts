/**
 * Runs once when the server starts. Opening the database and, in the demo,
 * loading the synthetic household here means the first visitor does not wait
 * for it, and the readiness probe turns green as soon as the server can serve.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { getDb } = await import("@/server/db");
  const { demoBase, isDemo } = await import("@/server/demo");
  const { loginRequired } = await import("@/auth/config");
  const { loadMembers } = await import("@/auth/members");
  try {
    // With login on and no usable members file the app still starts, and nobody can sign in (ADR-0012). Say so once.
    if (loginRequired()) {
      const members = loadMembers();
      if (!members.file) console.error(`Login is required and nobody can sign in: ${members.reason}`);
      else if (members.file.members.length === 0) console.error("Login is required and the members file names no member: nobody can sign in.");
    }
    if (isDemo()) await demoBase();
    else {
      const db = await getDb();
      // The private instance syncs with the banks by itself once a day, when SimpleFIN is configured (#60). Never in the demo.
      const { startAutoSync } = await import("@/ingest/auto-sync");
      startAutoSync(db);
    }
  } catch (error) {
    // The health endpoint reports it and retries; the process stays up.
    console.error(error);
  }
}
