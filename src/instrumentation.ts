/**
 * Runs once when the server starts. Opening the database and, in the demo,
 * loading the synthetic household here means the first visitor does not wait
 * for it, and the readiness probe turns green as soon as the server can serve.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { getDb } = await import("@/server/db");
  const { demoBase, isDemo } = await import("@/server/demo");
  try {
    if (isDemo()) await demoBase();
    else await getDb();
  } catch (error) {
    // The health endpoint reports it and retries; the process stays up.
    console.error(error);
  }
}
