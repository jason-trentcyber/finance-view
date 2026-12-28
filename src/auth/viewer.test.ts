import { chmodSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openTestDb, type DbHandle } from "@/db/client";
import { correctTransaction } from "@/server/corrections";
import { loadLedger } from "@/server/ledger";
import { getRecurring } from "@/server/recurring";
import { getDashboardConfig } from "@/server/settings";
import { unlinkTransfer } from "@/server/transfers";
import { seedSynthetic } from "@/synthetic/seed";
import { identify } from "./identify";
import { findMember, MembersError, readMembersFile, writeMembersFile, type Role } from "./members";
import { issueSession } from "./session";
import { addMember, outsideFolder, REPOSITORY } from "./testing";

/*
 * Issue #61: a second household member can look without being able to change anything.
 *
 * Check 1, "a viewer who changes data anyway", is the centre of this file. Nothing
 * here names the actions to test: the test reads every "use server" file itself
 * and takes every function it exports, so an action added later is tested without
 * anyone remembering to. What a real call of each looks like has to be written
 * down below (WRITES); an action with no entry there fails, which is how a new
 * action cannot be forgotten. Each is then called with a viewer's session, with
 * arguments an editor's session is shown to succeed with, so the refusal is the
 * role's doing and not a bad argument's.
 */

const world = vi.hoisted(() => ({ cookie: undefined as string | undefined, h: undefined as unknown, dbOpened: 0 }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (name: string) => (name === "fv_session" && world.cookie !== undefined ? { name, value: world.cookie } : undefined),
    set: () => {},
    delete: () => {},
  }),
}));
vi.mock("@/server/db", () => ({
  getDb: async () => {
    world.dbOpened += 1;
    return (world.h as DbHandle).db;
  },
}));

const LOOKING_ONLY = { ok: false, error: "You are signed in to look only, so nothing was changed." };
const SIGN_IN_FIRST = { ok: false, error: "Sign in to do that." };

/** Not household writes: signing in and out. A viewer must be able to do both. Everything else exported from a "use server" file is a write. */
const NOT_WRITES = ["src/auth/actions.ts#signInAction", "src/auth/actions.ts#signOutAction"];

const SRC = path.join(REPOSITORY, "src");
const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const actionFiles = walk(SRC).filter((f) => /\.(tsx?|jsx?)$/.test(f) && !/\.test\.tsx?$/.test(f) && /["']use server["']/.test(readFileSync(f, "utf8")));
const APP = path.join(SRC, "app");
const pages = walk(APP).filter((f) => /^page\.(tsx?|jsx?)$/.test(path.basename(f)));

type Action = (...args: unknown[]) => Promise<unknown>;
/** Every exported server action in the source tree, by "file#name". */
async function everyAction(): Promise<Map<string, Action>> {
  const found = new Map<string, Action>();
  for (const file of actionFiles) {
    for (const [name, action] of Object.entries((await import(/* @vite-ignore */ file)) as Record<string, unknown>)) {
      found.set(`${path.relative(REPOSITORY, file)}#${name}`, action as Action);
    }
  }
  return found;
}

const place = outsideFolder();
let h: DbHandle;
/** Ids and keys from the synthetic household that the calls below act on. */
const at = { stall: 0, correction: 0, linked: [0, 0] as [number, number], free: [0, 0] as [number, number], series: "" };

/**
 * What a call that really changes something looks like, for every write action.
 * `changes` is false only for an action that has nothing to change outside the demo.
 */
const WRITES: Record<string, { args: () => unknown[] | Promise<unknown[]>; changes: boolean }> = {
  "src/app/actions.ts#saveConfigAction": {
    args: async () => {
      const config = await getDashboardConfig(h.db);
      return [{ ...config, widgets: config.widgets.map((w) => (w.id === "investments" ? { ...w, visible: false } : w)) }];
    },
    changes: true,
  },
  "src/app/actions.ts#correctAction": { args: () => [{ transactionId: at.stall, readableName: "Market stall", categoryId: "groceries" }], changes: true },
  "src/app/actions.ts#unlinkTransferAction": { args: () => [...at.linked], changes: true },
  "src/app/actions.ts#linkTransferAction": { args: () => [...at.free], changes: true },
  "src/app/actions.ts#undoAction": { args: () => [at.correction], changes: true },
  "src/app/actions.ts#recurringDecisionAction": { args: () => [at.series, "dismissed"], changes: true },
  "src/app/actions.ts#setBudgetAction": { args: () => [{ categoryId: "groceries", monthlyCents: 43_200 }], changes: true },
  // Outside the demo there is nothing to start over, and an editor is told so. A viewer is refused before that.
  "src/app/actions.ts#startOverAction": { args: () => [], changes: false },
};

/** Every row of every table, so "the database is unchanged" means all of it and not only the table a test thought of. */
async function everything(): Promise<Record<string, string>> {
  const tables = (await h.db.execute(sql`select table_name from information_schema.tables where table_schema = 'public' order by table_name`)) as unknown as { rows: { table_name: string }[] };
  const out: Record<string, string> = {};
  for (const { table_name } of tables.rows) {
    const rows = (await h.db.execute(sql`select coalesce(string_agg(t::text, E'\n' order by t::text), '') as rows from ${sql.identifier(table_name)} t`)) as unknown as { rows: { rows: string }[] };
    out[table_name] = rows.rows[0]!.rows;
  }
  return out;
}

function sessionOf(username: string): string {
  const file = readMembersFile(place.file)!;
  return issueSession(file, findMember(file, username)!, Date.now());
}
/** Changes a member's role in the members file and nothing else about their entry, as editing the file by hand does. Their sessions are not ended. */
function setRole(username: string, role: Role) {
  const file = readMembersFile(place.file)!;
  writeMembersFile(place.file, { ...file, members: file.members.map((m) => (m.username === username ? { ...m, role } : m)) });
}
/** Writes the members file as someone with an editor might: any role at all, with the entry otherwise as it was. */
function writeRawRole(username: string, change: (entry: Record<string, unknown>) => void) {
  const raw = JSON.parse(readFileSync(place.file, "utf8")) as { members: Record<string, unknown>[] };
  change(raw.members.find((m) => m.username === username)!);
  writeFileSync(place.file, JSON.stringify(raw), { mode: 0o600 });
  chmodSync(place.file, 0o600);
}
async function outcome(run: () => unknown): Promise<unknown> {
  try {
    return await run();
  } catch (error) {
    const digest = String((error as { digest?: unknown }).digest ?? "");
    if (digest.startsWith("NEXT_REDIRECT;")) return { redirect: digest.split(";")[2]! };
    throw error;
  }
}

const logged = vi.spyOn(console, "error").mockImplementation(() => {});

beforeAll(async () => {
  h = await openTestDb();
  await seedSynthetic(h.db);
  world.h = h;
  await addMember(place.file, "ana", "a made up password for ana", "editor");
  await addMember(place.file, "ben", "a made up password for ben", "viewer");

  const ledger = await loadLedger(h.db);
  const tx = ledger.transactions;
  at.stall = tx.find((t) => t.originalDescription === "SQ *MRKT STALL 7")!.id;
  // A correction to undo.
  const coffee = tx.find((t) => t.id !== at.stall && t.transferKind === null && t.categoryId !== null && t.categoryId !== "groceries")!;
  at.correction = (await correctTransaction(h.db, { transactionId: coffee.id, readableName: "Corrected by an editor", categoryId: "groceries" })).correctionId;
  // The monthly moves to savings, newest first: the same amount each month. The two newest are freed, so each side can be linked to the other month's.
  const moves = tx.filter((t) => t.originalDescription.includes("ONLINE TRANSFER TO SAV") && t.transferWith !== null).reverse();
  expect(moves.length).toBeGreaterThanOrEqual(3);
  for (const move of moves.slice(0, 2)) await unlinkTransfer(h.db, { transactionId: move.id, withTransactionId: move.transferWith! });
  at.free = [moves[0]!.id, moves[1]!.transferWith!];
  at.linked = [moves[2]!.id, moves[2]!.transferWith!];
  at.series = (await getRecurring(h.db, ledger)).find((r) => r.decision === null)!.key;
});
beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("FV_DEMO", "");
  vi.stubEnv("FINANCE_VIEW_LOGIN", "required");
  vi.stubEnv("FINANCE_VIEW_USERS_FILE", place.file);
  setRole("ana", "editor");
  setRole("ben", "viewer");
  world.cookie = undefined;
  world.dbOpened = 0;
});
afterAll(async () => {
  vi.unstubAllEnvs();
  logged.mockRestore();
  place.remove();
  await h.close();
});

describe("the one function that says who a request is from also says what they may do", () => {
  it("an editor may change things, a viewer may not, and nobody may not", async () => {
    const { whoIsAsking, refusalToChange } = await import("./request");
    world.cookie = sessionOf("ana");
    expect(await whoIsAsking()).toEqual({ kind: "member", username: "ana", role: "editor", mayChange: true });
    expect(await refusalToChange()).toBeUndefined();
    world.cookie = sessionOf("ben");
    expect(await whoIsAsking()).toEqual({ kind: "member", username: "ben", role: "viewer", mayChange: false });
    expect(await refusalToChange()).toEqual(LOOKING_ONLY);
    for (const cookie of [undefined, "v1.e30.forged", `${sessionOf("ana")}x`]) {
      world.cookie = cookie;
      expect(await whoIsAsking()).toEqual({ kind: "nobody", mayChange: false });
      expect(await refusalToChange()).toEqual(SIGN_IN_FIRST);
    }
  });

  it("no source file but that one compares a role, so there is one place that decides", () => {
    const comparing = walk(SRC)
      .filter((f) => /\.(tsx?|jsx?)$/.test(f) && !/\.test\.tsx?$/.test(f))
      .filter((f) => /\.role\s*[!=]==?|[!=]==?\s*["'](viewer|editor)["']/.test(readFileSync(f, "utf8")))
      .map((f) => path.relative(REPOSITORY, f));
    expect(comparing).toEqual(["src/auth/identify.ts"]);
  });
});

describe("check 1: a viewer who changes data anyway", () => {
  it("the test finds the write actions by itself, and each has a real call written down", async () => {
    const found = [...(await everyAction()).keys()];
    // A filter that finds nothing cannot pass.
    expect(found).toEqual(expect.arrayContaining([...NOT_WRITES, "src/app/actions.ts#correctAction", "src/app/actions.ts#undoAction", "src/app/actions.ts#setBudgetAction"]));
    const writes = found.filter((name) => !NOT_WRITES.includes(name));
    expect(writes.length).toBeGreaterThanOrEqual(8);
    // A new action is a write until this file says what calling it looks like; and no entry is left for an action that is gone.
    expect(writes.sort()).toEqual(Object.keys(WRITES).sort());
    for (const exception of NOT_WRITES) expect(found).toContain(exception);
  });

  it("every write action, called with a viewer's session: refused, the database not opened and not changed; the same call from an editor goes through", async () => {
    const actions = await everyAction();
    for (const [name, action] of actions) {
      if (NOT_WRITES.includes(name)) continue;
      const write = WRITES[name];
      expect(write, `${name} is a server action with no entry in WRITES`).toBeDefined();
      const args = await write!.args();
      const before = await everything();

      // The viewer's session, valid and current, and arguments that would change something.
      world.cookie = sessionOf("ben");
      world.dbOpened = 0;
      expect(await action(...args), `${name}, as a viewer`).toEqual(LOOKING_ONLY);
      // And with nothing at all, so the refusal comes before any look at the arguments.
      expect(await action(), `${name}, as a viewer, with no arguments`).toEqual(LOOKING_ONLY);
      expect(world.dbOpened, `${name} opened the database for a viewer`).toBe(0);
      expect(await everything(), `${name} changed the database for a viewer`).toEqual(before);

      // The same call from an editor is not refused, so it was the role that refused it.
      world.cookie = sessionOf("ana");
      const asEditor = await action(...args);
      if (write!.changes) {
        expect(asEditor, `${name}, as an editor`).toMatchObject({ ok: true });
        expect(await everything(), `${name} is listed as changing something and changed nothing for an editor`).not.toEqual(before);
      } else {
        expect(asEditor, `${name}, as an editor`).toEqual({ ok: false, error: "Start over is only available in the demo." });
      }
    }
  });

  it("a viewer can still sign out, and it ends their session", async () => {
    const { signOutAction } = await import("./actions");
    const session = sessionOf("ben");
    world.cookie = session;
    expect(await outcome(() => signOutAction())).toEqual({ redirect: "/sign-in" });
    expect(identify(session, Date.now())).toEqual({ kind: "nobody", mayChange: false });
  });
});

describe("check 3: a viewer who sees less", () => {
  it("every page an editor can open, a viewer can open, and it reads the household for both", async () => {
    expect(pages.length).toBeGreaterThanOrEqual(9);
    for (const file of pages) {
      const url = `/${path.relative(APP, path.dirname(file))}`;
      const component = ((await import(/* @vite-ignore */ file)) as { default: (props: object) => unknown }).default;
      const opened: Record<string, unknown> = {};
      for (const member of ["ana", "ben"]) {
        world.cookie = sessionOf(member);
        world.dbOpened = 0;
        const result = await outcome(() => component({ params: Promise.resolve({}), searchParams: Promise.resolve({}) }));
        // The sign-in page sends anyone already signed in on to the dashboard; every other page renders and reads the household.
        opened[member] = url === "/sign-in" ? result : { rendered: result !== null && typeof result === "object" && !("redirect" in result), readHousehold: world.dbOpened > 0 };
      }
      expect(opened.ben, url).toEqual(opened.ana);
      expect(opened.ben, url).toEqual(url === "/sign-in" ? { redirect: "/" } : { rendered: true, readHousehold: true });
    }
  });

  it("a viewer and an editor are handed the same household: the same ledger, budgets, recurring charges, corrections and configuration", async () => {
    const { getHousehold } = await import("@/server/household");
    const seen: Record<string, unknown> = {};
    for (const member of ["ana", "ben"]) {
      world.cookie = sessionOf(member);
      const household = await getHousehold();
      const ledger = await household.ledger();
      seen[member] = {
        ledger,
        config: await household.config(),
        recurring: await household.recurring(ledger),
        budgets: [...(await household.budgets())],
        corrections: await household.corrections(10),
        reviewCount: await household.reviewCount(),
        today: await household.today(),
      };
      expect(household.mayChange, member).toBe(member === "ana");
    }
    expect(seen.ben).toEqual(seen.ana);
  });
});

describe("check 4: a demoted editor who keeps writing", () => {
  it("an editor changed to viewer while signed in is refused on their next write, with the session they already had", async () => {
    const { setBudgetAction } = await import("@/app/actions");
    const session = sessionOf("ana");
    world.cookie = session;
    expect(await setBudgetAction({ categoryId: "dining", monthlyCents: 10_000 })).toEqual({ ok: true, value: undefined });

    setRole("ana", "viewer");
    // The same cookie is still a valid session: they did not sign in again, and are not asked to.
    expect(identify(session, Date.now())).toEqual({ kind: "member", username: "ana", role: "viewer", mayChange: false });
    const before = await everything();
    world.dbOpened = 0;
    expect(await setBudgetAction({ categoryId: "dining", monthlyCents: 20_000 })).toEqual(LOOKING_ONLY);
    expect(world.dbOpened).toBe(0);
    expect(await everything()).toEqual(before);

    // And the other way: made an editor again, the same session may write again.
    setRole("ana", "editor");
    expect(await setBudgetAction({ categoryId: "dining", monthlyCents: 20_000 })).toEqual({ ok: true, value: undefined });
  });

  it("the role is not in the session, so there is nothing in a cookie to keep being an editor with", () => {
    const session = sessionOf("ana");
    const payload = JSON.parse(Buffer.from(session.split(".")[1]!, "base64url").toString("utf8")) as Record<string, unknown>;
    expect(Object.keys(payload).sort()).toEqual(["t", "u", "v"]);
    expect(JSON.stringify(payload)).not.toMatch(/editor|viewer|role/);
  });

  it("demoted with the command, which also asks for a new password: the session from before is refused outright, and the new one is a viewer's", async () => {
    const { setBudgetAction } = await import("@/app/actions");
    const old = sessionOf("ana");
    await addMember(place.file, "ana", "a made up password for ana", "viewer");
    const before = await everything();
    world.cookie = old;
    expect(await setBudgetAction({ categoryId: "dining", monthlyCents: 30_000 })).toEqual(SIGN_IN_FIRST);
    world.cookie = sessionOf("ana");
    expect(await setBudgetAction({ categoryId: "dining", monthlyCents: 30_000 })).toEqual(LOOKING_ONLY);
    expect(await everything()).toEqual(before);
  });
});

describe("check 5: an unknown role treated as editor", () => {
  const wrong: [string, (entry: Record<string, unknown>) => void][] = [
    ["admin", (e) => void (e.role = "admin")],
    ["owner", (e) => void (e.role = "owner")],
    ["Editor", (e) => void (e.role = "Editor")],
    ["EDITOR", (e) => void (e.role = "EDITOR")],
    ["editor with a space after it", (e) => void (e.role = "editor ")],
    ["editors", (e) => void (e.role = "editors")],
    ["an empty role", (e) => void (e.role = "")],
    ["a list of roles", (e) => void (e.role = ["editor"])],
    ["true", (e) => void (e.role = true)],
    ["null", (e) => void (e.role = null)],
    ["no role at all", (e) => void delete e.role],
  ];

  for (const [name, change] of wrong) {
    it(`a members file entry with the role ${name} is refused when the file is read, and nobody is promoted`, async () => {
      const { refusalToChange, whoIsAsking } = await import("./request");
      const { setBudgetAction } = await import("@/app/actions");
      // Sessions that were good a moment ago, for the member with the wrong role and for another member.
      const sessions = { ben: sessionOf("ben"), ana: sessionOf("ana") };
      const good = readFileSync(place.file, "utf8");
      try {
        writeRawRole("ben", change);
        expect(() => readMembersFile(place.file)).toThrow(MembersError);
        const before = await everything();
        for (const cookie of Object.values(sessions)) {
          // The file is refused whole: not even the member whose entry is right is let in, so the mistake is noticed.
          world.cookie = cookie;
          expect(identify(cookie, Date.now())).toEqual({ kind: "nobody", mayChange: false });
          expect((await whoIsAsking()).mayChange).toBe(false);
          expect(await refusalToChange()).toEqual(SIGN_IN_FIRST);
          expect(await setBudgetAction({ categoryId: "dining", monthlyCents: 40_000 })).toEqual(SIGN_IN_FIRST);
        }
        expect(await everything()).toEqual(before);
      } finally {
        writeFileSync(place.file, good, { mode: 0o600 });
      }
    });
  }

  it("the two roles there are, are read", () => {
    setRole("ben", "editor");
    expect(identify(sessionOf("ben"), Date.now())).toMatchObject({ role: "editor", mayChange: true });
    setRole("ben", "viewer");
    expect(identify(sessionOf("ben"), Date.now())).toMatchObject({ role: "viewer", mayChange: false });
  });
});

describe("check 6: login off changed", () => {
  const off: [string, Record<string, string>][] = [
    ["login off", { FINANCE_VIEW_LOGIN: "" }],
    ["the demo, with login set to required", { FV_DEMO: "true", FINANCE_VIEW_LOGIN: "required" }],
  ];

  for (const [name, env] of off) {
    it(`${name}: everyone may change things, whatever cookie they send, a viewer's included`, async () => {
      for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
      const { whoIsAsking, refusalToChange } = await import("./request");
      const { getHousehold } = await import("@/server/household");
      const viewer = (() => {
        vi.stubEnv("FV_DEMO", "");
        vi.stubEnv("FINANCE_VIEW_LOGIN", "required");
        const session = sessionOf("ben");
        for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
        return session;
      })();
      for (const cookie of [undefined, viewer, "v1.e30.forged"]) {
        world.cookie = cookie;
        expect(identify(cookie, Date.now())).toEqual({ kind: "open", mayChange: true });
        expect(await whoIsAsking()).toEqual({ kind: "open", mayChange: true });
        expect(await refusalToChange()).toBeUndefined();
        expect((await getHousehold()).mayChange).toBe(true);
      }
    });
  }

  it("login off: no write action refuses for want of a role or a session, and a write goes through", async () => {
    vi.stubEnv("FINANCE_VIEW_LOGIN", "");
    vi.stubEnv("FINANCE_VIEW_USERS_FILE", "");
    const actions = await everyAction();
    for (const [name, action] of actions) {
      if (NOT_WRITES.includes(name)) continue;
      const result = await action();
      expect(result, name).not.toEqual(LOOKING_ONLY);
      expect(result, name).not.toEqual(SIGN_IN_FIRST);
    }
    const { setBudgetAction } = await import("@/app/actions");
    const before = await everything();
    expect(await setBudgetAction({ categoryId: "transport", monthlyCents: 12_300 })).toEqual({ ok: true, value: undefined });
    expect((await everything()).budgets).not.toEqual(before.budgets);
  });
});
