import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runUserRemove, runUserSet } from "./cli";
import { identify } from "./identify";
import { findMember, loadMembers, membersFilePath, MembersError, readMembersFile } from "./members";
import { issueSession } from "./session";
import { addMember, FAST, outsideFolder, REPOSITORY } from "./testing";

// Issue #77, checks 3, 5 and 9: the members file and the two commands that write it.

const NOW = Date.UTC(2026, 11, 7, 9, 0, 0);
const PASSWORD = "synthetic-pass-shared-1";
let place: ReturnType<typeof outsideFolder>;
beforeEach(() => {
  place = outsideFolder();
});
afterEach(() => place.remove());

const env = () => ({ FINANCE_VIEW_LOGIN: "required", FINANCE_VIEW_USERS_FILE: place.file });
const who = (cookie: string | undefined) => identify(cookie, NOW, env(), REPOSITORY);
const sessionFor = (username: string) => {
  const file = readMembersFile(place.file)!;
  return issueSession(file, findMember(file, username)!, NOW);
};
const remove = (username: string, said: string[] = []) => runUserRemove([username], { env: env(), cwd: REPOSITORY, say: (line) => said.push(line) });
/** Runs a real command as a person would, with nothing typed. */
const command = (script: "user-set" | "user-remove", args: string[], extraEnv: Record<string, string> = {}, input = "") =>
  spawnSync("npx", ["tsx", `scripts/${script}.ts`, ...args], { cwd: REPOSITORY, env: { ...process.env, ...env(), ...extraEnv }, input, encoding: "utf8", timeout: 60_000 });

describe("check 3: a session that outlives its member", () => {
  it("a cookie issued before user:remove is refused after it", async () => {
    await addMember(place.file, "ana", PASSWORD);
    await addMember(place.file, "ben", PASSWORD);
    const [ana, ben] = [sessionFor("ana"), sessionFor("ben")];
    expect(who(ana)).toEqual({ kind: "member", username: "ana", role: "editor", mayChange: true });
    await remove("ana");
    expect(who(ana)).toEqual({ kind: "nobody", mayChange: false });
    // The other member's session is untouched.
    expect(who(ben)).toMatchObject({ kind: "member", username: "ben" });
  });

  it("a cookie issued before a password change is refused after it, even when the new password is the old one", async () => {
    await addMember(place.file, "ana", PASSWORD);
    const before = sessionFor("ana");
    expect(who(before).kind).toBe("member");
    await addMember(place.file, "ana", PASSWORD, "no role");
    expect(who(before)).toEqual({ kind: "nobody", mayChange: false });
    expect(who(sessionFor("ana")).kind).toBe("member");
  });

  it("a member removed and added again does not bring the old cookie back", async () => {
    await addMember(place.file, "ana", PASSWORD);
    const before = sessionFor("ana");
    await remove("ana");
    await addMember(place.file, "ana", PASSWORD);
    expect(who(before)).toEqual({ kind: "nobody", mayChange: false });
  });

  it("the app sees the change at the next request, with nothing restarted", async () => {
    await addMember(place.file, "ana", PASSWORD);
    const session = sessionFor("ana");
    expect(who(session).kind).toBe("member");
    await remove("ana");
    expect(who(session).kind).toBe("nobody");
    expect(who(undefined).kind).toBe("nobody");
  });
});

describe("check 5: a password that can be read", () => {
  it("the members file never contains the password, in any encoding a person would look for", async () => {
    await addMember(place.file, "ana", PASSWORD);
    const text = readFileSync(place.file, "utf8");
    expect(text).not.toContain(PASSWORD);
    expect(text).not.toContain(Buffer.from(PASSWORD).toString("base64"));
    expect(text).not.toContain(Buffer.from(PASSWORD).toString("base64url"));
    expect(text).not.toContain(Buffer.from(PASSWORD).toString("hex"));
    expect(Object.keys(readMembersFile(place.file)!.members[0]!).sort()).toEqual(["hash", "role", "salt", "scrypt", "username", "version"]);
    // And nothing else was left beside it.
    expect(readdirSync(place.dir)).toEqual(["members.json"]);
  });

  it("two members with the same password have different salts and different hashes", async () => {
    await addMember(place.file, "ana", PASSWORD);
    await addMember(place.file, "ben", PASSWORD);
    const [a, b] = readMembersFile(place.file)!.members;
    expect(a!.salt).not.toBe(b!.salt);
    expect(a!.hash).not.toBe(b!.hash);
    expect(Buffer.from(a!.salt, "base64url")).toHaveLength(16);
  });

  it("the command's output never contains the password: not what it says, not what it asks, not what it refuses", async () => {
    const said = await addMember(place.file, "ana", PASSWORD);
    expect(said.length).toBeGreaterThan(2);
    expect(said.join("\n")).not.toContain(PASSWORD);
    const refusals: string[] = [];
    const answers = [PASSWORD, `${PASSWORD}-typo`];
    await runUserSet(["ana"], { env: env(), cwd: REPOSITORY, askHidden: async () => answers.shift()!, say: (l) => refusals.push(l), scrypt: FAST }).catch((e: Error) => refusals.push(e.message));
    await runUserSet(["ana"], { env: env(), cwd: REPOSITORY, askHidden: async () => "short-one", say: (l) => refusals.push(l), scrypt: FAST }).catch((e: Error) => refusals.push(e.message));
    expect(refusals).toHaveLength(2);
    expect(refusals.join("\n")).not.toMatch(/synthetic-pass|short-one/);
  });

  it("a password given as an argument is refused, not used and not repeated", () => {
    for (const args of [["ana", "--role", "editor", PASSWORD], ["ana", PASSWORD, "--role", "editor"], ["ana", "--role", "editor", "--password", PASSWORD], ["ana", "--role", "editor", `--password=${PASSWORD}`]]) {
      const r = command("user-set", args);
      expect(r.status, args.join(" ")).toBe(2);
      expect(r.stderr).toContain("never given as an argument");
      expect(r.stdout + r.stderr).not.toContain(PASSWORD);
    }
    expect(existsSync(place.file)).toBe(false);
  }, 120_000);

  it("a password is not read from the environment or from a pipe: without a terminal the command refuses", () => {
    const r = command("user-set", ["ana", "--role", "editor"], { FINANCE_VIEW_PASSWORD: PASSWORD, PASSWORD, FINANCE_VIEW_USER_PASSWORD: PASSWORD }, `${PASSWORD}\n${PASSWORD}\n`);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("needs a terminal");
    expect(r.stdout + r.stderr).not.toContain(PASSWORD);
    expect(existsSync(place.file)).toBe(false);
  }, 60_000);

  it("a password shorter than 12 characters is refused, and so are two that differ; 12 is enough", async () => {
    await expect(addMember(place.file, "ana", "eleven-char")).rejects.toThrow(/at least 12 characters/);
    expect(existsSync(place.file)).toBe(false);
    const answers = [PASSWORD, `${PASSWORD}x`];
    await expect(runUserSet(["ana", "--role", "editor"], { env: env(), cwd: REPOSITORY, askHidden: async () => answers.shift()!, say: () => {}, scrypt: FAST })).rejects.toThrow(/not the same/);
    expect(existsSync(place.file)).toBe(false);
    await addMember(place.file, "ana", "twelve-chars");
    expect(readMembersFile(place.file)!.members).toHaveLength(1);
  });
});

describe("check 9: members inside the repository", () => {
  const inside = path.join(REPOSITORY, "test-results", "members-inside.json");
  const insideEnv = { FINANCE_VIEW_LOGIN: "required", FINANCE_VIEW_USERS_FILE: inside };
  afterEach(() => rmSync(inside, { force: true }));

  it("the app refuses a members file inside the repository, even a well-formed one", async () => {
    await addMember(place.file, "ana", PASSWORD);
    const session = sessionFor("ana");
    mkdirSync(path.dirname(inside), { recursive: true });
    writeFileSync(inside, readFileSync(place.file), { mode: 0o600 });
    expect(identify(session, NOW, insideEnv, REPOSITORY)).toEqual({ kind: "nobody", mayChange: false });
    expect(loadMembers(insideEnv, REPOSITORY)).toEqual({ file: undefined, reason: expect.stringContaining("inside the repository") });
    // The same file outside the repository is accepted, so it is the place that was refused.
    expect(identify(session, NOW, env(), REPOSITORY).kind).toBe("member");
    // From a folder inside the repository it is still inside the repository.
    expect(loadMembers(insideEnv, path.join(REPOSITORY, "src")).file).toBeUndefined();
  });

  describe("a name that begins with two dots is still inside the repository", () => {
    // `..members.json` in the repository's root is a file in the repository; only `..` followed by a separator leaves it.
    const cases: [string, string, "inside" | "outside"][] = [
      ["a file in the root whose name begins with two dots", path.join(REPOSITORY, "..members.json"), "inside"],
      ["a file in a folder whose name begins with two dots", path.join(REPOSITORY, "..data", "m.json"), "inside"],
      ["an ordinary file in the root", path.join(REPOSITORY, "m.json"), "inside"],
      ["a file beside the repository, written with ..", `${REPOSITORY}${path.sep}..${path.sep}fv-elsewhere-members.json`, "outside"],
    ];
    for (const [name, file, where] of cases) {
      const settings = { FINANCE_VIEW_LOGIN: "required", FINANCE_VIEW_USERS_FILE: file };
      const refusal = /inside the repository/;

      it(`${name} is ${where}: the app's loader`, () => {
        const loaded = loadMembers(settings, REPOSITORY);
        if (where === "inside") {
          expect(loaded).toEqual({ file: undefined, reason: expect.stringMatching(refusal) });
          expect(() => membersFilePath(settings, REPOSITORY)).toThrow(refusal);
          expect(identify("anything", NOW, settings, REPOSITORY)).toEqual({ kind: "nobody", mayChange: false });
        } else {
          expect(membersFilePath(settings, REPOSITORY)).toBe(path.resolve(file));
          expect(loaded).toEqual({ file: undefined, reason: expect.stringContaining("does not exist yet") });
        }
      });

      it(`${name} is ${where}: user:set and user:remove`, async () => {
        const set = runUserSet(["ana", "--role", "editor"], { env: settings, cwd: REPOSITORY, askHidden: async () => PASSWORD, say: () => {}, scrypt: FAST });
        const removed = runUserRemove(["ana"], { env: settings, cwd: REPOSITORY, say: () => {} });
        try {
          if (where === "inside") {
            await expect(set).rejects.toThrow(refusal);
            await expect(removed).rejects.toThrow(refusal);
            expect(existsSync(file)).toBe(false);
          } else {
            // Not refused for where it is: the removal finds no such member, and the member is added.
            await expect(removed).rejects.toThrow(/no member called ana/);
            await set;
            expect(readMembersFile(path.resolve(file))!.members.map((m) => m.username)).toEqual(["ana"]);
          }
        } finally {
          await set.catch(() => {});
          rmSync(file, { force: true });
          rmSync(path.join(REPOSITORY, "..data"), { recursive: true, force: true });
        }
      });
    }

    it("the real commands refuse them too", () => {
      for (const file of [path.join(REPOSITORY, "..members.json"), path.join(REPOSITORY, "..data", "m.json")]) {
        for (const [script, args] of [["user-set", ["ana", "--role", "editor"]], ["user-remove", ["ana"]]] as const) {
          const r = spawnSync("npx", ["tsx", `scripts/${script}.ts`, ...args], { cwd: REPOSITORY, env: { ...process.env, FINANCE_VIEW_USERS_FILE: file }, encoding: "utf8", timeout: 60_000 });
          expect(r.status, `${script} ${file}`).toBe(2);
          expect(r.stderr, `${script} ${file}`).toContain("inside the repository");
        }
        expect(existsSync(file)).toBe(false);
      }
    }, 120_000);
  });

  it("the app refuses a path outside the repository that is a link to a folder inside it", () => {
    const link = path.join(place.dir, "link");
    mkdirSync(path.dirname(inside), { recursive: true });
    symlinkSync(path.dirname(inside), link);
    expect(() => membersFilePath({ FINANCE_VIEW_USERS_FILE: path.join(link, "members-inside.json") }, REPOSITORY)).toThrow(/inside the repository/);
  });

  it("user:set refuses a members file inside the repository and writes nothing", async () => {
    await expect(addMember(inside, "ana", PASSWORD)).rejects.toThrow(MembersError);
    await expect(addMember(inside, "ana", PASSWORD)).rejects.toThrow(/inside the repository/);
    expect(existsSync(inside)).toBe(false);
    const r = spawnSync("npx", ["tsx", "scripts/user-set.ts", "ana", "--role", "editor"], { cwd: REPOSITORY, env: { ...process.env, ...insideEnv }, encoding: "utf8", timeout: 60_000 });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("inside the repository");
  }, 60_000);

  it("user:remove refuses a members file inside the repository and leaves it alone", async () => {
    await addMember(place.file, "ana", PASSWORD);
    mkdirSync(path.dirname(inside), { recursive: true });
    writeFileSync(inside, readFileSync(place.file), { mode: 0o600 });
    const before = readFileSync(inside, "utf8");
    await expect(runUserRemove(["ana"], { env: insideEnv, cwd: REPOSITORY, say: () => {} })).rejects.toThrow(/inside the repository/);
    expect(readFileSync(inside, "utf8")).toBe(before);
    const r = spawnSync("npx", ["tsx", "scripts/user-remove.ts", "ana"], { cwd: REPOSITORY, env: { ...process.env, ...insideEnv }, encoding: "utf8", timeout: 60_000 });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("inside the repository");
    expect(readFileSync(inside, "utf8")).toBe(before);
  }, 60_000);

  it("the file is written with mode 0600, when it is created and every time it is changed", async () => {
    const mode = () => statSync(place.file).mode & 0o777;
    const umask = process.umask(0);
    try {
      await addMember(place.file, "ana", PASSWORD);
      expect(mode()).toBe(0o600);
      await addMember(place.file, "ben", PASSWORD, "viewer");
      expect(mode()).toBe(0o600);
      await remove("ben");
      expect(mode()).toBe(0o600);
    } finally {
      process.umask(umask);
    }
  });

  it("a members file that others on the machine can read is refused, by the app and by both commands", async () => {
    await addMember(place.file, "ana", PASSWORD);
    const session = sessionFor("ana");
    for (const loose of [0o640, 0o604, 0o644, 0o660]) {
      chmodSync(place.file, loose);
      expect(who(session), loose.toString(8)).toEqual({ kind: "nobody", mayChange: false });
      await expect(addMember(place.file, "ben", PASSWORD)).rejects.toThrow(/owner only/);
      await expect(remove("ana")).rejects.toThrow(/owner only/);
    }
    chmodSync(place.file, 0o600);
    expect(who(session).kind).toBe("member");
  });

  it("with the setting on and no usable members file, nobody is signed in and nothing throws", async () => {
    expect(identify("anything", NOW, { FINANCE_VIEW_LOGIN: "required" }, REPOSITORY)).toEqual({ kind: "nobody", mayChange: false });
    expect(who("anything")).toEqual({ kind: "nobody", mayChange: false });
    writeFileSync(place.file, "not json", { mode: 0o600 });
    expect(who("anything")).toEqual({ kind: "nobody", mayChange: false });
    writeFileSync(place.file, JSON.stringify({ format: 1, secret: "short", members: [] }), { mode: 0o600 });
    expect(who("anything")).toEqual({ kind: "nobody", mayChange: false });
    expect(identify("anything", NOW, { FINANCE_VIEW_LOGIN: "required", FINANCE_VIEW_USERS_FILE: "relative/members.json" }, REPOSITORY)).toEqual({ kind: "nobody", mayChange: false });
  });
});

describe("the commands", () => {
  it("a new member needs a role; an existing one keeps theirs unless told otherwise; the role is stored", async () => {
    await expect(addMember(place.file, "ana", PASSWORD, "no role")).rejects.toThrow(/--role editor or --role viewer/);
    await addMember(place.file, "ana", PASSWORD, "viewer");
    expect(findMember(readMembersFile(place.file)!, "ana")!.role).toBe("viewer");
    await addMember(place.file, "ana", PASSWORD, "no role");
    expect(findMember(readMembersFile(place.file)!, "ana")!.role).toBe("viewer");
    await addMember(place.file, "ana", PASSWORD, "editor");
    expect(findMember(readMembersFile(place.file)!, "ana")!.role).toBe("editor");
    await expect(runUserSet(["ana", "--role", "owner"], { env: env(), cwd: REPOSITORY, askHidden: async () => PASSWORD, say: () => {}, scrypt: FAST })).rejects.toThrow(/editor or viewer/);
  });

  it("usernames are the same member whatever their case", async () => {
    await addMember(place.file, "Ana", PASSWORD);
    await addMember(place.file, "ANA", PASSWORD, "viewer");
    const members = readMembersFile(place.file)!.members;
    expect(members.map((m) => [m.username, m.role])).toEqual([["Ana", "viewer"]]);
    const said: string[] = [];
    await remove("aNa", said);
    expect(said).toEqual(["removed: Ana can no longer sign in, and their sessions are ended."]);
    expect(readMembersFile(place.file)!.members).toEqual([]);
  });

  it("the secret that signs sessions is made once and kept across changes", async () => {
    await addMember(place.file, "ana", PASSWORD);
    const secret = readMembersFile(place.file)!.secret;
    expect(Buffer.from(secret, "base64url")).toHaveLength(32);
    await addMember(place.file, "ben", PASSWORD);
    await remove("ana");
    expect(readMembersFile(place.file)!.secret).toBe(secret);
  });

  it("removing someone who is not a member, or a name no member could have, is refused", async () => {
    await addMember(place.file, "ana", PASSWORD);
    await expect(remove("ben")).rejects.toThrow(/no member called ben/);
    await expect(addMember(place.file, "../ana", PASSWORD)).rejects.toThrow(/letters, digits/);
    await expect(addMember(place.file, "a".repeat(33), PASSWORD)).rejects.toThrow(/letters, digits/);
    expect(readMembersFile(place.file)!.members.map((m) => m.username)).toEqual(["ana"]);
  });
});
