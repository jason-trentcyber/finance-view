import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { SESSION_SECONDS } from "./config";
import { findMember, usernameKey, type Member, type MembersFile } from "./members";

/*
 * A session is a signed value in a cookie: `v1.<payload>.<signature>`. The payload
 * names the member, the version of their entry in the members file, and when it
 * was issued. The signature is HMAC-SHA256 with the secret in the same file.
 * Nothing about a session is stored: it is good while its signature holds, it is
 * younger than 30 days, and the member's entry still has that version.
 */

const PREFIX = "v1";
const payloadSchema = z.strictObject({ u: z.string().min(1).max(64), v: z.string().min(1).max(64), t: z.number().int().nonnegative() });
/** A clock a little ahead of this one is not a forgery; an hour ahead is. */
const CLOCK_SKEW_SECONDS = 60;

function sign(secret: string, signed: string): Buffer {
  return createHmac("sha256", Buffer.from(secret, "base64url")).update(signed).digest();
}

export function issueSession(file: MembersFile, member: Member, nowMs: number): string {
  const payload = Buffer.from(JSON.stringify({ u: usernameKey(member.username), v: member.version, t: Math.floor(nowMs / 1000) })).toString("base64url");
  const signed = `${PREFIX}.${payload}`;
  return `${signed}.${sign(file.secret, signed).toString("base64url")}`;
}

/** The member a session belongs to, or nothing if it is forged, older than 30 days, or issued before their entry last changed. */
export function memberOfSession(file: MembersFile, token: string | undefined, nowMs: number): Member | undefined {
  if (!token || token.length > 1024) return undefined;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== PREFIX) return undefined;
  const given = Buffer.from(parts[2]!, "base64url");
  const expected = sign(file.secret, `${PREFIX}.${parts[1]}`);
  // The signature is checked before anything in the payload is believed.
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return undefined;
  let payload;
  try {
    payload = payloadSchema.parse(JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")));
  } catch {
    return undefined;
  }
  const age = Math.floor(nowMs / 1000) - payload.t;
  if (age < -CLOCK_SKEW_SECONDS || age >= SESSION_SECONDS) return undefined;
  const member = findMember(file, payload.u);
  if (!member || member.version !== payload.v) return undefined;
  return member;
}
