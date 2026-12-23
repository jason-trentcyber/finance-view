import { DEFAULT_SCRYPT, findMember, passwordMatches, usernameKey, type MembersFile, type ScryptParams } from "./members";
import { issueSession } from "./session";
import type { Throttle } from "./throttle";

export type SignInResult = { ok: true; session: string; username: string } | { ok: false; reason: "wrong" | "locked" };

/** The longest username and password looked at. Longer input is a wrong password like any other. */
const MAX_USERNAME = 64;
const MAX_PASSWORD = 1024;

/**
 * One sign-in attempt. An unknown username, a wrong password and a members file
 * that cannot be used all end the same way: "wrong", after one hash. A username
 * with 5 wrong passwords behind it is "locked" for 15 minutes without the
 * password being looked at.
 */
export async function attemptSignIn(input: {
  username: string;
  password: string;
  nowMs: number;
  members: MembersFile | undefined;
  throttle: Throttle;
  /** The cost of the hash computed for a username that is no member's. */
  scrypt?: ScryptParams;
}): Promise<SignInResult> {
  const key = usernameKey(input.username).slice(0, MAX_USERNAME);
  if (!input.throttle.begin(key, input.nowMs)) return { ok: false, reason: "locked" };
  const plausible = input.username.trim().length <= MAX_USERNAME && input.password.length <= MAX_PASSWORD;
  const member = plausible && input.members ? findMember(input.members, input.username) : undefined;
  const matches = await passwordMatches(member, input.password.slice(0, MAX_PASSWORD), input.scrypt ?? DEFAULT_SCRYPT);
  if (!matches || !member || !input.members) return { ok: false, reason: "wrong" };
  input.throttle.succeeded(key);
  return { ok: true, session: issueSession(input.members, member, input.nowMs), username: member.username };
}
