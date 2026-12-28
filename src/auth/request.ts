import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { loginRequired, SESSION_COOKIE, SIGN_IN_PATH } from "./config";
import { identify, OPEN, type Who } from "./identify";

export const SIGN_IN_FIRST = "Sign in to do that.";
export const LOOKING_ONLY = "You are signed in to look only, so nothing was changed.";

/**
 * Who this request is from (ADR-0012). The one function every page and every
 * server action asks, directly or through the two helpers below. Its answer
 * also says whether they may change anything (#61): a viewer may not.
 */
export async function whoIsAsking(): Promise<Who> {
  // Asked first so that with login off no cookie is read, and code outside a request (the MCP server over stdio) is not affected.
  if (!loginRequired()) return OPEN;
  return identify((await cookies()).get(SESSION_COOKIE)?.value, Date.now());
}

/** For anything that renders household data: without a valid session it goes to the sign-in page and never returns. */
export async function requireMember(): Promise<Exclude<Who, { kind: "nobody" }>> {
  const who = await whoIsAsking();
  if (who.kind === "nobody") redirect(SIGN_IN_PATH);
  return who;
}

/**
 * For a server action that changes anything: the refusal to return, or nothing
 * when the action may go ahead. Without a valid session it says to sign in; to a
 * member who may only look it says so. Asked before anything else in the action,
 * so a refused request reads nothing and writes nothing.
 * src/auth/viewer.test.ts lists the actions itself and fails on one that does not ask.
 */
export async function refusalToChange(): Promise<{ ok: false; error: string } | undefined> {
  const who = await whoIsAsking();
  if (who.kind === "nobody") return { ok: false, error: SIGN_IN_FIRST };
  return who.mayChange ? undefined : { ok: false, error: LOOKING_ONLY };
}
