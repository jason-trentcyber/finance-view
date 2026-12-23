/** Whether this process is the public demo (FV_DEMO=true, ADR-0005). */
export function isDemo(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  const v = env.FV_DEMO?.trim().toLowerCase();
  if (!v || v === "false" || v === "0" || v === "no") return false;
  if (v === "true" || v === "1" || v === "yes") return true;
  throw new Error(`FV_DEMO must be true or false, not "${env.FV_DEMO}"`);
}
