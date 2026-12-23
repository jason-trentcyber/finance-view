import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { loginRequired, SESSION_COOKIE, SIGN_IN_PATH } from "./config";
import { identify, type Who } from "./identify";

export const SIGN_IN_FIRST = "Sign in to do that.";

/**
 * Who this request is from (ADR-0012). The one function every page and every
 * server action asks, directly or through the two helpers below; #61 builds
 * what a viewer may not do on its answer.
 */
export async function whoIsAsking(): Promise<Who> {
  // Asked first so that with login off no cookie is read, and code outside a request (the MCP server over stdio) is not affected.
  if (!loginRequired()) return { kind: "open" };
  return identify((await cookies()).get(SESSION_COOKIE)?.value, Date.now());
}

/** For anything that renders household data: without a valid session it goes to the sign-in page and never returns. */
export async function requireMember(): Promise<Exclude<Who, { kind: "nobody" }>> {
  const who = await whoIsAsking();
  if (who.kind === "nobody") redirect(SIGN_IN_PATH);
  return who;
}

/** For a server action: the refusal to return without a valid session, or nothing when the action may go ahead. */
export async function refusalWithoutMember(): Promise<{ ok: false; error: string } | undefined> {
  const who = await whoIsAsking();
  return who.kind === "nobody" ? { ok: false, error: SIGN_IN_FIRST } : undefined;
}
