import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readMembersFile, type MembersFile } from "./members";
import { memberOfSession } from "./session";
import { attemptSignIn } from "./sign-in";
import { addMember, FAST, outsideFolder } from "./testing";
import { Throttle } from "./throttle";

// Issue #77, checks 4 and 6: guessing is slowed, and a username cannot be confirmed.

const START = Date.UTC(2026, 11, 7, 9, 0, 0);
const MINUTE = 60_000;
const RIGHT = "synthetic-pass-ana-1";
const place = outsideFolder();
let members: MembersFile;
let throttle: Throttle;

beforeAll(async () => {
  await addMember(place.file, "ana", RIGHT);
  await addMember(place.file, "ben", "synthetic-pass-ben-1");
  members = readMembersFile(place.file)!;
});
beforeEach(() => {
  throttle = new Throttle();
});
afterAll(place.remove);

const attempt = (username: string, password: string, nowMs: number) => attemptSignIn({ username, password, nowMs, members, throttle, scrypt: FAST });
/** The same attempt against an instance whose members file cannot be used. */
const attemptWithNoFile = (username: string, password: string, nowMs: number) => attemptSignIn({ username, password, nowMs, members: undefined, throttle, scrypt: FAST });

describe("check 4: unlimited guessing", () => {
  it("the sixth attempt within 15 minutes is refused even with the right password, and the same attempt 15 minutes later succeeds", async () => {
    for (let i = 0; i < 5; i++) expect(await attempt("ana", `wrong-password-${i}`, START + i * MINUTE)).toEqual({ ok: false, reason: "wrong" });
    const sixthAt = START + 5 * MINUTE;
    expect(await attempt("ana", RIGHT, sixthAt)).toEqual({ ok: false, reason: "locked" });
    // Still waiting just before the 15 minutes are up, counted from the fifth wrong password.
    expect(await attempt("ana", RIGHT, START + 4 * MINUTE + 15 * MINUTE - 1)).toEqual({ ok: false, reason: "locked" });
    const later = await attempt("ana", RIGHT, sixthAt + 15 * MINUTE);
    expect(later.ok).toBe(true);
  });

  it("another username is not affected", async () => {
    for (let i = 0; i < 5; i++) await attempt("ana", `wrong-password-${i}`, START);
    expect((await attempt("ana", RIGHT, START)).ok).toBe(false);
    expect((await attempt("ben", "synthetic-pass-ben-1", START)).ok).toBe(true);
  });

  it("the username is locked however its case is written", async () => {
    for (const name of ["ana", "ANA", "Ana", " ana ", "aNa"]) await attempt(name, "wrong-password-x", START);
    expect(await attempt("Ana", RIGHT, START + MINUTE)).toEqual({ ok: false, reason: "locked" });
  });

  it("the fifth attempt is still looked at, and a right password before the limit starts the count again", async () => {
    for (let i = 0; i < 4; i++) await attempt("ana", "wrong-password-x", START);
    expect((await attempt("ana", RIGHT, START)).ok).toBe(true);
    for (let i = 0; i < 4; i++) expect(await attempt("ana", "wrong-password-x", START + MINUTE)).toEqual({ ok: false, reason: "wrong" });
    expect((await attempt("ana", RIGHT, START + MINUTE)).ok).toBe(true);
  });

  it("six attempts made at the same moment do not get six looks at the password", async () => {
    const results = await Promise.all(["w1", "w2", "w3", "w4", "w5", RIGHT].map((password) => attempt("ana", password, START)));
    expect(results.filter((r) => !r.ok && r.reason === "wrong")).toHaveLength(5);
    expect(results[5]).toEqual({ ok: false, reason: "locked" });
  });

  it("waiting attempts do not make the wait longer", async () => {
    for (let i = 0; i < 5; i++) await attempt("ana", "wrong-password-x", START);
    for (let m = 1; m < 15; m++) expect((await attempt("ana", RIGHT, START + m * MINUTE)).ok).toBe(false);
    expect((await attempt("ana", RIGHT, START + 15 * MINUTE)).ok).toBe(true);
  });

  it("when the count of usernames is full, a new one is refused rather than an old one forgotten", async () => {
    throttle = new Throttle(3);
    for (let i = 0; i < 5; i++) await attempt("ana", "wrong-password-x", START);
    await attempt("nobody-1", "x", START);
    await attempt("nobody-2", "x", START);
    expect(await attempt("ben", "synthetic-pass-ben-1", START + MINUTE)).toEqual({ ok: false, reason: "locked" });
    expect(await attempt("ana", RIGHT, START + MINUTE)).toEqual({ ok: false, reason: "locked" });
    // Fifteen minutes on the old counts are over and there is room again.
    expect((await attempt("ben", "synthetic-pass-ben-1", START + 16 * MINUTE)).ok).toBe(true);
  });
});

describe("check 6: a username that can be confirmed", () => {
  it("an unknown username and a known one with a wrong password get the same answer", async () => {
    const known = await attempt("ana", "wrong-password-x", START);
    const unknown = await attempt("zed", "wrong-password-x", START);
    expect(known).toEqual({ ok: false, reason: "wrong" });
    expect(unknown).toEqual(known);
  });

  it("an unknown username is locked after 5 attempts exactly as a known one is", async () => {
    const answers: Record<string, string[]> = { ana: [], zed: [] };
    for (const name of ["ana", "zed"]) {
      for (let i = 0; i < 7; i++) {
        const r = await attempt(name, "wrong-password-x", START);
        answers[name]!.push(r.ok ? "ok" : r.reason);
      }
    }
    expect(answers.zed).toEqual(answers.ana);
    expect(answers.ana).toEqual(["wrong", "wrong", "wrong", "wrong", "wrong", "locked", "locked"]);
  });

  it("a hash is computed for an unknown username too: it takes about as long as a known one", async () => {
    const time = async (name: string) => {
      const started = performance.now();
      for (let i = 0; i < 4; i++) await attempt(name, "wrong-password-x", START);
      return performance.now() - started;
    };
    const known = await time("ana");
    const unknown = await time("zed");
    const none = await (async () => {
      const started = performance.now();
      for (let i = 0; i < 4; i++) await attemptWithNoFile("yan", "wrong-password-x", START);
      return performance.now() - started;
    })();
    // Without the hash an unknown username answers in well under a millisecond; a hash at this cost takes tens.
    expect(unknown).toBeGreaterThan(known / 4);
    expect(none).toBeGreaterThan(known / 4);
  });

  it("with no usable members file nobody signs in, and the answer is the same again", async () => {
    expect(await attemptWithNoFile("ana", RIGHT, START)).toEqual({ ok: false, reason: "wrong" });
  });

  it("the right password signs in, whatever the case of the username, and the session names the member as stored", async () => {
    const r = await attempt("ANA", RIGHT, START);
    expect(r.ok && r.username).toBe("ana");
    expect(r.ok && memberOfSession(members, r.session, START)?.username).toBe("ana");
    expect((await attempt("ana", RIGHT.toUpperCase(), START)).ok).toBe(false);
    expect((await attempt("ana", "", START)).ok).toBe(false);
    expect((await attempt("ana", `${RIGHT}${"x".repeat(2000)}`, START)).ok).toBe(false);
  });
});
