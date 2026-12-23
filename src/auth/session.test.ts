import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SESSION_SECONDS } from "./config";
import { findMember, readMembersFile, type MembersFile } from "./members";
import { issueSession, memberOfSession } from "./session";
import { addMember, outsideFolder } from "./testing";

// Issue #77, check 2: a forged session is refused.

const NOW = Date.UTC(2026, 11, 7, 9, 0, 0);
const DAY = 24 * 3600 * 1000;
const place = outsideFolder();
let file: MembersFile;
let session: string;

beforeAll(async () => {
  await addMember(place.file, "ana", "synthetic-pass-ana-1");
  await addMember(place.file, "ben", "synthetic-pass-ben-1");
  file = readMembersFile(place.file)!;
  session = issueSession(file, findMember(file, "ana")!, NOW);
});
afterAll(place.remove);

const payloadOf = (token: string) => JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString("utf8")) as { u: string; v: string; t: number };
const withPayload = (token: string, payload: object) => {
  const [prefix, , signature] = token.split(".");
  return `${prefix}.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.${signature}`;
};

describe("a session cookie", () => {
  it("names its member while it is whole", () => {
    expect(memberOfSession(file, session, NOW)?.username).toBe("ana");
    expect(memberOfSession(file, session, NOW + 29 * DAY)?.username).toBe("ana");
  });

  it("is refused when the username in it is changed, even to another member's with that member's version", () => {
    const ben = findMember(file, "ben")!;
    const original = payloadOf(session);
    expect(memberOfSession(file, withPayload(session, { ...original, u: "ben" }), NOW)).toBeUndefined();
    expect(memberOfSession(file, withPayload(session, { ...original, u: "ben", v: ben.version }), NOW)).toBeUndefined();
    // The same change is accepted once it is signed with the real secret, so it is the signature that refused it.
    const signed = `v1.${Buffer.from(JSON.stringify({ ...original, u: "ben", v: ben.version })).toString("base64url")}`;
    const resigned = `${signed}.${createHmac("sha256", Buffer.from(file.secret, "base64url")).update(signed).digest("base64url")}`;
    expect(memberOfSession(file, resigned, NOW)?.username).toBe("ben");
  });

  it("is refused when it was signed with another secret", () => {
    const other: MembersFile = { ...file, secret: Buffer.alloc(32, 7).toString("base64url") };
    const forged = issueSession(other, findMember(other, "ana")!, NOW);
    expect(payloadOf(forged)).toEqual(payloadOf(session));
    expect(memberOfSession(file, forged, NOW)).toBeUndefined();
    expect(memberOfSession(other, forged, NOW)?.username).toBe("ana");
  });

  it("is refused once it is 30 days old, and not a second before", () => {
    expect(SESSION_SECONDS).toBe(30 * 24 * 3600);
    expect(memberOfSession(file, session, NOW + 30 * DAY - 1000)?.username).toBe("ana");
    expect(memberOfSession(file, session, NOW + 30 * DAY)).toBeUndefined();
    expect(memberOfSession(file, session, NOW + 400 * DAY)).toBeUndefined();
  });

  it("is refused when its issue time is moved forward to make an old cookie young, or lies in the future", () => {
    const old = payloadOf(session);
    expect(memberOfSession(file, withPayload(session, { ...old, t: old.t + 40 * 24 * 3600 }), NOW + 45 * DAY)).toBeUndefined();
    const fromTheFuture = issueSession(file, findMember(file, "ana")!, NOW + DAY);
    expect(memberOfSession(file, fromTheFuture, NOW)).toBeUndefined();
  });

  it("is refused when it is not a session at all", () => {
    const [prefix, payload, signature] = session.split(".");
    for (const junk of [undefined, "", "x", "a.b.c", `${prefix}.${payload}`, `${prefix}.${payload}.`, `v2.${payload}.${signature}`, `${session}.x`, `${prefix}.${payload}.${signature}A`, "x".repeat(5000)]) {
      expect(memberOfSession(file, junk, NOW), String(junk).slice(0, 30)).toBeUndefined();
    }
  });
});
