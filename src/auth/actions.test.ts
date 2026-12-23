import { chmodSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { identify } from "./identify";
import { readMembersFile } from "./members";
import { addMember, outsideFolder } from "./testing";

// Issue #77, checks 4, 6, 7, 8 and 10, at the two server actions a browser calls: what they answer and what cookie they set.

interface SetCookie {
  name: string;
  value: string;
  options: Record<string, unknown>;
}
const world = vi.hoisted(() => ({ cookie: undefined as string | undefined, set: [] as SetCookie[] }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "fv_session" && world.cookie !== undefined ? { name, value: world.cookie } : undefined),
    set: (name: string, value: string, options: Record<string, unknown>) => void world.set.push({ name, value, options }),
  }),
}));

const { signInAction, signOutAction } = await import("./actions");

const START = Date.UTC(2026, 11, 7, 9, 0, 0);
const MINUTE = 60_000;
const RIGHT = "synthetic-pass-ana-1";
const WRONG = { error: "That username and password do not match." };
const place = outsideFolder();
const logged = vi.spyOn(console, "error").mockImplementation(() => {});

beforeAll(async () => {
  await addMember(place.file, "ana", RIGHT);
  await addMember(place.file, "ben", "synthetic-pass-ben-1");
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: START });
  vi.unstubAllEnvs();
  vi.stubEnv("FV_DEMO", "");
  vi.stubEnv("FINANCE_VIEW_LOGIN", "required");
  vi.stubEnv("FINANCE_VIEW_USERS_FILE", place.file);
  delete (globalThis as { __fvSignInThrottle?: unknown }).__fvSignInThrottle;
  world.cookie = undefined;
  world.set = [];
});
afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  logged.mockRestore();
  place.remove();
});

/** Submits the sign-in form. Says what the action returned, or where it redirected to. */
async function signIn(username: string, password: string, next?: string): Promise<{ error?: string; username?: string; redirect?: string }> {
  const form = new FormData();
  form.set("username", username);
  form.set("password", password);
  if (next !== undefined) form.set("next", next);
  try {
    return await signInAction({}, form);
  } catch (error) {
    const digest = String((error as { digest?: unknown }).digest ?? "");
    if (!digest.startsWith("NEXT_REDIRECT;")) throw error;
    return { redirect: digest.split(";")[2]! };
  }
}
async function signOut(): Promise<string> {
  try {
    await signOutAction();
  } catch (error) {
    const digest = String((error as { digest?: unknown }).digest ?? "");
    if (digest.startsWith("NEXT_REDIRECT;")) return digest.split(";")[2]!;
    throw error;
  }
  return "no redirect";
}
const who = (cookie: string | undefined) => identify(cookie, Date.now());

describe("check 7: a cookie a script or another site can use", () => {
  it("the session cookie is HttpOnly, Secure and SameSite=Lax, for the whole site, for 30 days", async () => {
    expect(await signIn("ana", RIGHT)).toEqual({ redirect: "/" });
    expect(world.set).toHaveLength(1);
    const { name, value, options } = world.set[0]!;
    expect(name).toBe("fv_session");
    expect(options).toEqual({ httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 30 * 24 * 3600 });
    expect(who(value)).toEqual({ kind: "member", username: "ana", role: "editor", mayChange: true });
  });

  it("the cookie holds no password and no hash", async () => {
    await signIn("ana", RIGHT);
    const value = world.set[0]!.value;
    const decoded = value.split(".").map((part) => Buffer.from(part, "base64url").toString("latin1")).join(" ");
    const member = readMembersFile(place.file)!.members.find((m) => m.username === "ana")!;
    for (const secret of [RIGHT, member.hash, member.salt, readMembersFile(place.file)!.secret]) {
      expect(value).not.toContain(secret);
      expect(decoded).not.toContain(secret);
    }
  });
});

describe("check 6: a username that can be confirmed", () => {
  it("an unknown username and a known one with a wrong password give the same answer, and neither sets a cookie", async () => {
    const known = await signIn("ana", "wrong-password-x");
    const unknown = await signIn("zed", "wrong-password-x");
    expect(known).toEqual({ ...WRONG, username: "ana" });
    expect(unknown).toEqual({ ...WRONG, username: "zed" });
    // The same but for the name the person typed themselves.
    expect({ ...known, username: "" }).toEqual({ ...unknown, username: "" });
    expect(world.set).toEqual([]);
  });

  it("an instance where nobody can sign in answers the same way: no members file, an unreadable one, one others can read", async () => {
    vi.stubEnv("FINANCE_VIEW_USERS_FILE", `${place.dir}/missing.json`);
    expect(await signIn("ana", RIGHT)).toEqual({ ...WRONG, username: "ana" });
    vi.stubEnv("FINANCE_VIEW_USERS_FILE", "");
    expect(await signIn("ana", RIGHT)).toEqual({ ...WRONG, username: "ana" });
    vi.stubEnv("FINANCE_VIEW_USERS_FILE", place.file);
    chmodSync(place.file, 0o644);
    try {
      expect(await signIn("ana", RIGHT)).toEqual({ ...WRONG, username: "ana" });
    } finally {
      chmodSync(place.file, 0o600);
    }
    expect(world.set).toEqual([]);
    // The reason goes to the server's log, never to the browser.
    expect(logged.mock.calls.map((c) => String(c[0])).join("\n")).toMatch(/nobody can sign in/);
  });

  it("the password is never sent back, and nothing is sent back for a form with no fields", async () => {
    const answer = await signIn("ana", "wrong-password-x");
    expect(JSON.stringify(answer)).not.toContain("wrong-password-x");
    expect(await signInAction({}, new FormData())).toEqual({ ...WRONG, username: "" });
  });
});

describe("check 4: unlimited guessing", () => {
  it("the sixth attempt within 15 minutes is refused even with the right password and sets no cookie; 15 minutes later it signs in", async () => {
    for (let i = 0; i < 5; i++) {
      vi.setSystemTime(START + i * MINUTE);
      expect(await signIn("ana", `wrong-password-${i}`)).toMatchObject(WRONG);
    }
    vi.setSystemTime(START + 5 * MINUTE);
    const sixth = await signIn("ana", RIGHT);
    expect(sixth.error).toMatch(/Too many attempts/);
    expect(sixth.redirect).toBeUndefined();
    expect(world.set).toEqual([]);
    // Another username is not affected, and an unknown one is refused in the same words.
    expect(await signIn("ben", "synthetic-pass-ben-1")).toEqual({ redirect: "/" });
    world.set = [];
    for (let i = 0; i < 5; i++) await signIn("zed", "wrong-password-x");
    expect((await signIn("zed", "wrong-password-x")).error).toBe(sixth.error);

    vi.setSystemTime(START + 5 * MINUTE + 15 * MINUTE);
    expect(await signIn("ana", RIGHT)).toEqual({ redirect: "/" });
    expect(world.set).toHaveLength(1);
  });
});

describe("check 8: sign-in used to send a person elsewhere", () => {
  it("a destination on another site lands on the dashboard", async () => {
    for (const next of ["//example.com/x", "https://example.com/x", "/\\example.com"]) expect(await signIn("ana", RIGHT, next), next).toEqual({ redirect: "/" });
  });

  it("a path on this site is where the person lands", async () => {
    expect(await signIn("ana", RIGHT, "/transactions?q=COFFEE")).toEqual({ redirect: "/transactions?q=COFFEE" });
    expect(await signIn("ana", RIGHT)).toEqual({ redirect: "/" });
  });

  it("a wrong password goes nowhere, whatever the destination", async () => {
    expect(await signIn("ana", "wrong-password-x", "/budget")).toEqual({ ...WRONG, username: "ana" });
  });
});

describe("check 10: sign out that does not", () => {
  it("after signing out, the old cookie is refused, and the browser is told to forget it", async () => {
    await signIn("ana", RIGHT);
    const old = world.set[0]!.value;
    expect(who(old).kind).toBe("member");
    world.cookie = old;
    world.set = [];
    expect(await signOut()).toBe("/sign-in");
    expect(who(old)).toEqual({ kind: "nobody", mayChange: false });
    expect(world.set).toEqual([{ name: "fv_session", value: "", options: { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 0 } }]);
    // The member can sign in again, and gets a session that works.
    world.set = [];
    await signIn("ana", RIGHT);
    expect(who(world.set[0]!.value).kind).toBe("member");
    expect(who(old)).toEqual({ kind: "nobody", mayChange: false });
  });

  it("one member signing out does not sign another out", async () => {
    await signIn("ana", RIGHT);
    await signIn("ben", "synthetic-pass-ben-1");
    const [ana, ben] = world.set.map((c) => c.value);
    world.cookie = ana;
    await signOut();
    expect(who(ana).kind).toBe("nobody");
    expect(who(ben)).toMatchObject({ kind: "member", username: "ben" });
  });

  it("a forged cookie cannot sign a member out", async () => {
    await signIn("ana", RIGHT);
    const real = world.set[0]!.value;
    const [prefix, payload] = real.split(".");
    world.cookie = `${prefix}.${payload}.${Buffer.alloc(32, 1).toString("base64url")}`;
    await signOut();
    expect(who(real).kind).toBe("member");
  });
});

describe("check 11: the setting off, or the demo", () => {
  it("neither action does anything: no sign-in, no cookie, and the members file is not touched", async () => {
    await signIn("ana", RIGHT);
    const session = world.set[0]!.value;
    for (const env of [{ FINANCE_VIEW_LOGIN: "" }, { FINANCE_VIEW_LOGIN: "required", FV_DEMO: "true" }]) {
      for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
      world.set = [];
      world.cookie = session;
      expect(await signIn("ana", RIGHT)).toEqual(WRONG);
      expect(await signOut()).toBe("no redirect");
      expect(world.set).toEqual([]);
      vi.unstubAllEnvs();
      vi.stubEnv("FINANCE_VIEW_LOGIN", "required");
      vi.stubEnv("FINANCE_VIEW_USERS_FILE", place.file);
      vi.stubEnv("FV_DEMO", "");
      // Still the same entry, so signing out while off ended nothing.
      expect(who(session).kind).toBe("member");
    }
  });
});
