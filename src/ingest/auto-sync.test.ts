import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openTestDb, type DbHandle } from "@/db/client";
import { bankTransactions, householdMeta } from "@/db/schema";
import { FakeNamingProvider } from "@/naming/provider";
import { loadLedger } from "@/server/ledger";
import { seedSynthetic } from "@/synthetic/seed";
import { ATTEMPT_KEY, autoSyncConfigured, describeSync, loadSyncSummary, MIN_GAP_MS, readSyncStatus, runAutoSync, startAutoSync, STATUS_KEY } from "./auto-sync";
import { parseAccessUrl, type Fetch } from "./simplefin";
import { SYNCED_THROUGH, syncSimplefin, type AccountChoices } from "./simplefin-sync";

vi.mock("server-only", () => ({}));

// Issue #60: the private instance syncs with the banks by itself, once a day.
// Everything here is invented: the credential, the accounts and every transaction. Time is injected; nothing waits on a clock.

const USER = "demo-user-60";
const PASSWORD = "demo-secret-pw-60";
const ACCESS_URL = `https://${USER}:${PASSWORD}@bridge.example.test/simplefin`;
const ACCESS = parseAccessUrl(ACCESS_URL);
const unix = (iso: string) => Date.parse(iso) / 1000;
/** The first sync, by hand, the day before the app's first look. */
const FIRST_DAY = "2026-06-01";
const AT = (iso: string) => () => new Date(iso);
const FIRST_LOOK = "2026-06-02T09:00:00Z";
const CHOICES: AccountChoices = { "ACT-60": { name: "Everyday Checking", type: "checking" } };

let scratch: string;
let env: Record<string, string>;
let db: DbHandle;
let calls: string[];

interface BridgeOptions {
  /** Transactions the Bridge holds: id, posted day, amount. */
  transactions?: [id: string, day: string, amount: string][];
  problems?: string[];
  extraAccount?: boolean;
}

/** A stand-in for the Bridge. Like the real one, a window holds only the transactions posted inside it. */
function bridge(options: BridgeOptions = {}): Fetch {
  return async (url) => {
    calls.push(url);
    const query = new URL(url).searchParams;
    const [start, end] = [Number(query.get("start-date")), Number(query.get("end-date"))];
    const inside = (options.transactions ?? []).filter(([, day]) => unix(`${day}T12:00:00Z`) >= start && unix(`${day}T12:00:00Z`) < end);
    const account = (id: string, transactions: unknown[]) => ({ id, name: id, conn_id: "c1", currency: "USD", balance: "100.00", "balance-date": unix("2026-06-01T12:00:00Z"), transactions });
    return {
      status: 200,
      json: async () => ({
        errlist: (options.problems ?? []).map((msg) => ({ msg })),
        connections: [{ conn_id: "c1", org_name: "Harbor Bank (invented)" }],
        accounts: [
          account("ACT-60", inside.map(([id, day, amount]) => ({ id, posted: unix(`${day}T12:00:00Z`), amount, description: "INVENTED CAFE 4471 SPRINGFIELD" }))),
          ...(options.extraAccount ? [account("ACT-NEW", [])] : []),
        ],
      }),
    };
  };
}

const run = (fetchFn: Fetch, now: string, extra: { env?: Record<string, string> } = {}) =>
  runAutoSync({ db: db.db, env: extra.env ?? env, cwd: path.join(scratch, "repo"), now: AT(now), fetch: fetchFn, provider: new FakeNamingProvider() });

const meta = async (key: string) => (await db.db.select().from(householdMeta).where(eq(householdMeta.key, key)))[0]?.value ?? null;
const hoursLater = (iso: string, hours: number) => new Date(Date.parse(iso) + hours * 3_600_000).toISOString();

beforeEach(async () => {
  scratch = mkdtempSync(path.join(os.tmpdir(), "finance-view-60-"));
  mkdirSync(path.join(scratch, "repo"));
  const data = path.join(scratch, "data");
  mkdirSync(data);
  writeFileSync(path.join(data, "access-url"), `${ACCESS_URL}\n`, { mode: 0o600 });
  writeFileSync(path.join(data, "accounts.json"), JSON.stringify(CHOICES));
  env = { FINANCE_VIEW_SIMPLEFIN_ACCESS_FILE: path.join(data, "access-url"), FINANCE_VIEW_SIMPLEFIN_ACCOUNTS_FILE: path.join(data, "accounts.json") };
  calls = [];
  db = await openTestDb();
  // The first sync, run by hand as it is today: the year, once. After it the app's syncs are ordinary ones.
  await syncSimplefin(db.db, { access: ACCESS, choices: CHOICES, fetch: bridge(), provider: new FakeNamingProvider(), today: FIRST_DAY });
  calls = [];
});
afterEach(async () => {
  await db.close();
  rmSync(scratch, { recursive: true, force: true });
});

describe("check 1: a restart loop that spends the day's requests", () => {
  it("ten starts in an hour make at most one attempt", async () => {
    const outcomes: string[] = [];
    for (let i = 0; i < 10; i++) outcomes.push(await run(bridge(), hoursLater(FIRST_LOOK, i / 10)));
    expect(outcomes).toEqual(["synced", ...Array(9).fill("too-soon")]);
    expect(calls).toHaveLength(1);
  });

  it("a failed attempt counts too: the next start does not try again", async () => {
    const failing: Fetch = async (url) => {
      calls.push(url);
      return { status: 503, json: async () => ({}) };
    };
    expect(await run(failing, FIRST_LOOK)).toBe("failed");
    expect(await run(failing, hoursLater(FIRST_LOOK, 1))).toBe("too-soon");
    expect(calls).toHaveLength(1);
  });

  it("is counted from the last attempt, in the database: a new process 20 hours later may try, 19 hours later may not", async () => {
    expect(await run(bridge(), FIRST_LOOK)).toBe("synced");
    expect(await meta(ATTEMPT_KEY)).toBe(new Date(FIRST_LOOK).toISOString());
    expect(await run(bridge(), hoursLater(FIRST_LOOK, MIN_GAP_MS / 3_600_000 - 1))).toBe("too-soon");
    expect(await run(bridge(), hoursLater(FIRST_LOOK, MIN_GAP_MS / 3_600_000))).toBe("synced");
    expect(calls).toHaveLength(2);
  });
});

describe("check 2: two syncs at once", () => {
  it("a second trigger while one runs does nothing", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    let started = 0;
    const slow: Fetch = async (url, init) => {
      started++;
      await gate;
      return bridge()(url, init);
    };
    const first = run(slow, FIRST_LOOK);
    while (started === 0) await new Promise((r) => setTimeout(r, 5));
    expect(await run(bridge(), hoursLater(FIRST_LOOK, 25))).toBe("busy");
    release();
    expect(await first).toBe("synced");
    expect(calls).toHaveLength(1);
    // It is free again afterwards.
    expect(await run(bridge(), hoursLater(FIRST_LOOK, 25))).toBe("synced");
  });
});

describe("check 3: a failed sync that takes the app down", () => {
  const FAILURES: [string, Fetch][] = [
    ["a Bridge that answers with an error", async () => ({ status: 500, json: async () => ({ errors: ["internal"] }) })],
    ["a non-200 answer", async () => ({ status: 403, json: async () => ({}) })],
    ["malformed JSON", async () => ({ status: 200, json: async () => JSON.parse("{not json") })],
    ["nothing at all", async () => Promise.reject(new Error("socket hang up"))],
  ];

  it("each is recorded as a failure, with no rejection left unhandled, and the next day's attempt still happens", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      let now = FIRST_LOOK;
      for (const [what, failing] of FAILURES) {
        expect(await run(failing, now), what).toBe("failed");
        expect((await readSyncStatus(db.db))?.kind, what).toBe("failed");
        now = hoursLater(now, 21);
      }
      expect(await run(bridge(), now)).toBe("synced");
      await new Promise((r) => setTimeout(r, 20));
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
    expect(unhandled).toEqual([]);
  });

  it("the app still answers its health check afterwards", async () => {
    await run(FAILURES[3]![1], FIRST_LOOK);
    const before = process.env.PGLITE_DIR;
    process.env.PGLITE_DIR = "memory://";
    try {
      const { GET } = await import("@/app/api/health/route");
      const response = await GET();
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ status: "ok" });
    } finally {
      if (before === undefined) delete process.env.PGLITE_DIR;
      else process.env.PGLITE_DIR = before;
    }
  });
});

describe("check 4: a failure reported as success", () => {
  it("when the Bridge reports a problem the status says the attempt failed, and the sync marker is where it was", async () => {
    const before = await meta(SYNCED_THROUGH);
    expect(before).toBe(FIRST_DAY);
    expect(await run(bridge({ problems: ["Harbor Bank (invented) needs you to sign in again"] }), FIRST_LOOK)).toBe("failed");

    const status = await readSyncStatus(db.db);
    expect(status?.kind).toBe("failed");
    expect(status?.message).toContain("Harbor Bank (invented) needs you to sign in again");
    expect(await meta(SYNCED_THROUGH)).toBe(before);
    expect(describeSync(await meta(SYNCED_THROUGH), status)).toContain("failed");
  });

  it("a clean attempt moves the marker and says so", async () => {
    expect(await run(bridge(), FIRST_LOOK)).toBe("synced");
    expect(await meta(SYNCED_THROUGH)).toBe("2026-06-02");
    expect((await readSyncStatus(db.db))?.kind).toBe("synced");
    expect(describeSync(await meta(SYNCED_THROUGH), await readSyncStatus(db.db))).toBe("Banks last synced 2026-06-02.");
  });
});

describe("check 5: a year-long sync started by itself", () => {
  it("an account new to the accounts file: no request is made, and the status says a person is needed", async () => {
    writeFileSync(env.FINANCE_VIEW_SIMPLEFIN_ACCOUNTS_FILE!, JSON.stringify({ ...CHOICES, "ACT-NEW": { name: "New Savings", type: "savings" } }));
    expect(await run(bridge(), FIRST_LOOK)).toBe("needs-a-person");
    expect(calls).toEqual([]);
    const status = await readSyncStatus(db.db);
    expect(status).toMatchObject({ kind: "needs-a-person" });
    expect(status?.message).toContain("npm run sync");
    // Not an attempt: nothing was asked of the Bridge, so a person's fix can be followed by a sync the same day.
    expect(await meta(ATTEMPT_KEY)).toBeNull();
  });

  it("a year still owed: no request is made", async () => {
    await db.db.insert(householdMeta).values({ key: "simplefin_year_owed", value: FIRST_DAY });
    expect(await run(bridge(), FIRST_LOOK)).toBe("needs-a-person");
    expect(calls).toEqual([]);
  });

  it("no accounts chosen yet: no request is made", async () => {
    writeFileSync(env.FINANCE_VIEW_SIMPLEFIN_ACCOUNTS_FILE!, "{}");
    expect(await run(bridge(), FIRST_LOOK)).toBe("needs-a-person");
    expect(calls).toEqual([]);
  });

  it("an account the Bridge had stopped returning is back: one ordinary request, no year asked for, nothing imported, a person is needed", async () => {
    // A person's sync of the whole year, in which the Bridge does not return ACT-NEW: it is remembered as not returned.
    const both: AccountChoices = { ...CHOICES, "ACT-NEW": { name: "New Savings", type: "savings" } };
    await syncSimplefin(db.db, { access: ACCESS, choices: both, fetch: bridge(), provider: new FakeNamingProvider(), today: FIRST_DAY, wholeYear: true });
    writeFileSync(env.FINANCE_VIEW_SIMPLEFIN_ACCOUNTS_FILE!, JSON.stringify(both));
    calls = [];

    // The next day it is back. Its history was never fetched, so an ordinary sync cannot cover it.
    const outcome = await run(bridge({ extraAccount: true, transactions: [["tx-1", "2026-06-02", "-4.50"]] }), FIRST_LOOK);
    expect(outcome).toBe("needs-a-person");
    expect(calls).toHaveLength(1);
    expect(await db.db.select().from(bankTransactions)).toHaveLength(0);
    expect(await meta(SYNCED_THROUGH)).toBe(FIRST_DAY);
    expect((await readSyncStatus(db.db))?.message).toContain("stopped returning");
  });

  it("an account the Bridge returns that the file does not name: one ordinary request, nothing imported, a person is needed", async () => {
    const outcome = await run(bridge({ extraAccount: true, transactions: [["tx-1", "2026-06-01", "-4.50"]] }), FIRST_LOOK);
    expect(outcome).toBe("needs-a-person");
    expect(calls).toHaveLength(1);
    expect(await db.db.select().from(bankTransactions)).toHaveLength(0);
    expect((await readSyncStatus(db.db))?.message).toContain("npm run sync");
  });
});

describe("check 6: the demo or the synthetic household reaching the Bridge", () => {
  it("makes no request in the demo, and schedules nothing", async () => {
    const demo = { ...env, FV_DEMO: "true" };
    expect(await run(bridge(), FIRST_LOOK, { env: demo })).toBe("demo");
    expect(calls).toEqual([]);
    expect(autoSyncConfigured(demo)).toBe(false);
    expect(await meta(ATTEMPT_KEY)).toBeNull();
  });

  it("makes no request against the synthetic household", async () => {
    const synthetic = await openTestDb();
    try {
      await seedSynthetic(synthetic.db);
      const outcome = await runAutoSync({ db: synthetic.db, env, cwd: path.join(scratch, "repo"), now: AT(FIRST_LOOK), fetch: bridge(), provider: new FakeNamingProvider() });
      expect(outcome).toBe("synthetic");
      expect(calls).toEqual([]);
      expect(await loadSyncSummary(synthetic.db, env)).toBeNull();
    } finally {
      await synthetic.close();
    }
  });

  it("is off, and makes no request, with either file unset", async () => {
    for (const unset of ["FINANCE_VIEW_SIMPLEFIN_ACCESS_FILE", "FINANCE_VIEW_SIMPLEFIN_ACCOUNTS_FILE"]) {
      const partial = { ...env };
      delete partial[unset];
      expect(await run(bridge(), FIRST_LOOK, { env: partial }), unset).toBe("off");
      expect(autoSyncConfigured(partial), unset).toBe(false);
    }
    expect(calls).toEqual([]);
  });

  it("refuses a credential file inside the repository, and says so", async () => {
    const inside = { ...env, FINANCE_VIEW_SIMPLEFIN_ACCESS_FILE: path.join(scratch, "repo", "access-url") };
    expect(await run(bridge(), FIRST_LOOK, { env: inside })).toBe("failed");
    expect(calls).toEqual([]);
    expect((await readSyncStatus(db.db))?.message).toContain("points inside the repository");
  });
});

describe("check 7: the credential in view", () => {
  it("appears in no log line, status or page text, including on failure", async () => {
    const lines: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((...a) => void lines.push(a.join(" ")));
    const error = vi.spyOn(console, "error").mockImplementation((...a) => void lines.push(a.join(" ")));
    try {
      // Every way a failure can carry the credential: in a problem the Bridge reports, and in an error the network raises.
      const leaks: Fetch[] = [
        bridge({ problems: [`Sign in at https://${USER}:${PASSWORD}@bank.example.test failed for ${PASSWORD}`] }),
        async () => Promise.reject(new Error(`connect failed to https://${USER}:${PASSWORD}@bridge.example.test`)),
        async () => ({ status: 200, json: async () => Promise.reject(new SyntaxError(`bad JSON near ${PASSWORD}`)) }),
      ];
      let now = FIRST_LOOK;
      for (const leak of leaks) {
        await run(leak, now);
        now = hoursLater(now, 21);
      }
      // Through the scheduler as well, which logs.
      startAutoSync(db.db, { env, cwd: path.join(scratch, "repo"), now: AT(now), fetch: leaks[0]!, provider: new FakeNamingProvider() });
      for (let i = 0; i < 100 && !lines.some((l) => l.startsWith("auto-sync")); i++) await new Promise((r) => setTimeout(r, 20));

      const status = await readSyncStatus(db.db);
      const shown = [JSON.stringify(status), describeSync(await meta(SYNCED_THROUGH), status), (await loadSyncSummary(db.db, env)) ?? "", ...lines, await meta(STATUS_KEY) ?? ""].join("\n");
      expect(lines.some((l) => l.startsWith("auto-sync"))).toBe(true);
      for (const secret of [USER, PASSWORD, ACCESS.authorization.slice(6)]) expect(shown, secret).not.toContain(secret);
    } finally {
      log.mockRestore();
      error.mockRestore();
      const g = globalThis as unknown as { __fvAutoSyncTimer?: ReturnType<typeof setInterval> };
      if (g.__fvAutoSyncTimer) clearInterval(g.__fvAutoSyncTimer);
      delete g.__fvAutoSyncTimer;
    }
  });
});

describe("check 8: stale pages", () => {
  it("after a sync adds a transaction, the next read of the household shows it", async () => {
    const before = await loadLedger(db.db);
    expect(before.transactions.some((t) => t.amountCents === -4_50)).toBe(false);
    expect(await run(bridge({ transactions: [["tx-60-1", "2026-06-02", "-4.50"]] }), FIRST_LOOK)).toBe("synced");
    const after = await loadLedger(db.db);
    expect(after.transactions.filter((t) => t.amountCents === -4_50)).toHaveLength(1);
  });

  it("the page's line about the banks follows the sync without a restart", async () => {
    expect(await loadSyncSummary(db.db, env)).toBe("Banks last synced 2026-06-01.");
    await run(bridge(), FIRST_LOOK);
    expect(await loadSyncSummary(db.db, env)).toBe("Banks last synced 2026-06-02.");
  });

  it("says nothing when the app does not sync by itself", async () => {
    expect(await loadSyncSummary(db.db, {})).toBeNull();
  });
});
