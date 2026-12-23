import { loginRequired } from "./config";
import { loadMembers, type Role } from "./members";
import { memberOfSession } from "./session";

/**
 * Who a request is from.
 * - `open`: login is not switched on (or this is the demo), so nobody is asked.
 * - `member`: a household member with a valid session.
 * - `nobody`: login is on and there is no valid session. Nothing of the household is shown.
 */
export type Who = { kind: "open" } | { kind: "member"; username: string; role: Role } | { kind: "nobody" };

type Env = Readonly<Record<string, string | undefined>>;

/**
 * The one decision everything else asks for (the proxy, every page through
 * getHousehold, every server action). With login off the cookie is not looked at.
 */
export function identify(sessionCookie: string | undefined, nowMs: number, env: Env = process.env, cwd: string = process.cwd()): Who {
  if (!loginRequired(env)) return { kind: "open" };
  const members = loadMembers(env, cwd);
  if (!members.file) return { kind: "nobody" };
  const member = memberOfSession(members.file, sessionCookie, nowMs);
  // The role is stored and passed on, and nothing here acts on it: what a viewer may not do is #61.
  return member ? { kind: "member", username: member.username, role: member.role } : { kind: "nobody" };
}
