import { loginRequired } from "./config";
import { loadMembers, type Role } from "./members";
import { memberOfSession } from "./session";

/**
 * Who a request is from, and what they may do (#61).
 * - `open`: login is not switched on (or this is the demo), so nobody is asked, and everyone may change things.
 * - `member`: a household member with a valid session. An editor may change things; a viewer may only look.
 * - `nobody`: login is on and there is no valid session. Nothing of the household is shown.
 *
 * `mayChange` is the only thing anything else reads to decide whether a write goes
 * ahead or a control is shown. Nothing else compares a role.
 */
export type Who =
  | { kind: "open"; mayChange: true }
  | { kind: "member"; username: string; role: Role; mayChange: boolean }
  | { kind: "nobody"; mayChange: false };

/** The answer when login is off, or in the demo: nobody is asked, and everyone is an editor. */
export const OPEN: Who = { kind: "open", mayChange: true };
const NOBODY: Who = { kind: "nobody", mayChange: false };

type Env = Readonly<Record<string, string | undefined>>;

/**
 * The one decision everything else asks for (the proxy, every page through
 * getHousehold, every server action): who this is, and whether they may change
 * anything. With login off the cookie is not looked at.
 */
export function identify(sessionCookie: string | undefined, nowMs: number, env: Env = process.env, cwd: string = process.cwd()): Who {
  if (!loginRequired(env)) return OPEN;
  const members = loadMembers(env, cwd);
  if (!members.file) return NOBODY;
  const member = memberOfSession(members.file, sessionCookie, nowMs);
  if (!member) return NOBODY;
  // The role is the one in the members file now, not one remembered from sign-in, so a change to it holds from the member's next request.
  // Only "editor" may change things: any other role, a viewer's or one nobody has thought of yet, may only look.
  return { kind: "member", username: member.username, role: member.role, mayChange: member.role === "editor" };
}
