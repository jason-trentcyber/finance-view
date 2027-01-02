import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { asc, eq as eq0 } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openDb, openTestDb } from "@/db/client";
import { accounts, annotations, bankTransactions, householdMeta, rules } from "@/db/schema";
import { readSyncStatus, runAutoSync, startAutoSync } from "@/ingest/auto-sync";
import { ingest } from "@/ingest/ingest";
import { parseAccessUrl, type Fetch } from "@/ingest/simplefin";
import { syncSimplefin, type AccountChoices } from "@/ingest/simplefin-sync";
import { HOSTED_MODEL, OPENROUTER_URL, type Post } from "@/naming/openrouter";
import { FakeNamingProvider } from "@/naming/provider";
import { importStatements } from "./import-statements";
import { nameWaitingCommand } from "./name-waiting";
import { sync } from "./sync";

vi.mock("server-only", () => ({}));

// Issue #3: where an instance calls the hosted model: the command for transactions already waiting, a sync by hand,
// a rebuild from statement files, and the daily sync. Everything here is invented: the key, the credential, the account and every transaction.

const KEY = "sk-or-invented-0000-not-a-real-key";
const BRIDGE_USER = "demo-user-3";
const BRIDGE_PASSWORD = "demo-secret-pw-3";
const ACCESS_URL = `https://${BRIDGE_USER}:${BRIDGE_PASSWORD}@bridge.example.test/simplefin`;
const DESCRIPTIONS = ["INVENTED NOODLE BAR 4471", "INVENTED HARDWARE SUPPLY", "POS DEBIT PURCHASE", "STARBUCKS STORE 08812", "CORNER RULED SHOP"];
/** Nothing a command prints, logs or stores as a status may hold any of these. */
const NEVER_SHOWN = [KEY, BRIDGE_USER, BRIDGE_PASSWORD, "INVENTED", "NOODLE", "HARDWARE", "POS DEBIT", "STARBUCKS", "Noodle", "Starbucks", "RULED"];

let scratch: string;
let root: string;
let data: string;
let keyFile: string;
let hostedOn: Record<string, string>;

const fetchSpy = vi.fn(() => {
  throw new Error("a real network request was attempted");
});
beforeAll(() => vi.stubGlobal("fetch", fetchSpy));
afterAll(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  scratch = mkdtempSync(path.join(os.tmpdir(), "finance-view-3c-"));
  root = path.join(scratch, "repo");
  data = path.join(scratch, "data");
  mkdirSync(root);
  mkdirSync(data);
  keyFile = path.join(data, "openrouter-key");
  writeFileSync(keyFile, `${KEY}\n`, { mode: 0o600 });
  hostedOn = { FINANCE_VIEW_HOSTED_NAMING: "on", FINANCE_VIEW_OPENROUTER_KEY_FILE: keyFile };
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

/** Stands in for OpenRouter. Sure of the noodle bar, unsure of everything else; remembers what it was asked. */
function model(status = 200) {
  const asked: string[][] = [];
  const post: Post = async (url, init) => {
    expect(url).toBe(OPENROUTER_URL);
    const descriptions = JSON.parse((JSON.parse(init.body) as { messages: { content: string }[] }).messages[1]!.content) as string[];
    asked.push(descriptions);
    const content = JSON.stringify(descriptions.map((d, k) => (d.includes("NOODLE") ? { i: k + 1, sure: true, name: "Invented Noodle Bar", category: "dining" } : { i: k + 1, sure: false })));
    return { status, json: async () => ({ choices: [{ message: { content } }] }) };
  };
  return { asked, post };
}

interface Ran {
  code: number;
  out: string[];
  err: string[];
  all: string;
}

function expectNothingPrivate(text: string) {
  for (const secret of NEVER_SHOWN) expect(text, secret).not.toContain(secret);
}

// ---- the command for the transactions already waiting -----------------------------------------

describe("npm run name:waiting", () => {
  let dbDir: string;

  /** An instance as it is before hosted naming: one account, five transactions, everything no rule names waiting. */
  beforeEach(async () => {
    dbDir = path.join(data, "db");
    const h = await openDb({ url: "", dir: dbDir });
    try {
      await h.db.insert(accounts).values({ id: "chk", name: "Everyday Checking", institution: "Invented Bank", type: "checking", class: "asset", source: "synced", lastUpdatedAt: new Date("2026-03-31T00:00:00Z") });
      const transactions = [...DESCRIPTIONS, DESCRIPTIONS[0]!].map((description, i) => ({ accountId: "chk", externalId: `x${i}`, postedOn: "2026-03-14" as const, amountCents: -1000 - i, description, balanceCents: null }));
      await ingest(h.db, { transactions }, new FakeNamingProvider());
      // A rule made since: the command must apply it, and must not send what it names.
      await h.db.insert(rules).values({ pattern: "CORNER RULED", match: "contains", readableName: "Corner Shop", categoryId: "shopping", origin: "user" });
    } finally {
      await h.close();
    }
  });

  const run = async (args: string[], env: Record<string, string | undefined>, post?: Post): Promise<Ran> => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await nameWaitingCommand({ args, env: { PGLITE_DIR: dbDir, ...env }, cwd: root, out: (l) => out.push(l), err: (l) => err.push(l), post });
    return { code, out, err, all: [...out, ...err].join("\n") };
  };

  const stored = async () => {
    const h = await openDb({ url: "", dir: dbDir });
    try {
      return await h.db
        .select({ description: bankTransactions.originalDescription, amountCents: bankTransactions.amountCents, name: annotations.readableName, status: annotations.status })
        .from(bankTransactions)
        .innerJoin(annotations, eq0(annotations.transactionId, bankTransactions.id))
        .orderBy(asc(bankTransactions.id));
    } finally {
      await h.close();
    }
  };

  it("without --go it says how many would be sent, sends nothing and writes nothing", async () => {
    const before = await stored();
    const m = model();
    const ran = await run([], hostedOn, m.post);

    expect(ran.code).toBe(0);
    expect(ran.out).toEqual([
      "6 transaction(s) waiting for review; 4 of them are named by no rule and not by the built-in list.",
      `With --go, 3 distinct description(s) would be sent to ${HOSTED_MODEL} in 1 request(s): the description text and nothing else.`,
      "Nothing was sent and nothing was written. This was the check.",
    ]);
    expect(m.asked).toEqual([]);
    expect(await stored()).toEqual(before);
    expect(before.every((t) => t.status === "needs_review")).toBe(true);
    expectNothingPrivate(ran.all);
  });

  it("with --go it sends what no rule and not the list names, stores a sure answer as a guess, and prints counts only", async () => {
    const m = model();
    const ran = await run(["--go"], hostedOn, m.post);

    expect(ran.code).toBe(0);
    expect(ran.out).toEqual([
      "6 transaction(s) waiting for review; 4 of them are named by no rule and not by the built-in list.",
      "hosted naming: 3 description(s) sent in 1 request(s)",
      "4 transaction(s) named, each marked as a guess; 2 still waiting for review.",
    ]);
    // The repeated description went once; the rule's and the list's were not sent.
    expect(m.asked).toEqual([["INVENTED NOODLE BAR 4471", "INVENTED HARDWARE SUPPLY", "POS DEBIT PURCHASE"]]);
    expect((await stored()).map((t) => [t.name, t.status])).toEqual([
      ["Invented Noodle Bar", "provider"],
      [null, "needs_review"],
      [null, "needs_review"],
      ["Starbucks", "provider"],
      ["Corner Shop", "rule"],
      ["Invented Noodle Bar", "provider"],
    ]);
    // The bank's side of every row is as it was.
    expect((await stored()).map((t) => [t.description, t.amountCents])).toEqual([...DESCRIPTIONS, DESCRIPTIONS[0]!].map((d, i) => [d, -1000 - i]));
    expectNothingPrivate(ran.all);

    // Running it again asks only about what is still waiting.
    const again = model();
    const second = await run(["--go"], hostedOn, again.post);
    expect(second.out[0]).toBe("2 transaction(s) waiting for review; 2 of them are named by no rule and not by the built-in list.");
    expect(again.asked).toEqual([["INVENTED HARDWARE SUPPLY", "POS DEBIT PURCHASE"]]);
  });

  it("a request that fails names nothing, says so in a few fixed words, and exits 4", async () => {
    const before = await stored();
    const ran = await run(["--go"], hostedOn, model(401).post);
    expect(ran.code).toBe(4);
    expect(ran.out.slice(1)).toEqual(["hosted naming: 3 description(s) sent in 1 request(s), 1 with no usable answer (HTTP 401)", "2 transaction(s) named, each marked as a guess; 4 still waiting for review."]);
    // The rule and the list still named theirs; what the model was asked about waits.
    expect((await stored()).filter((t) => t.status === "needs_review").map((t) => t.description)).toEqual(before.filter((t) => /INVENTED|POS/.test(t.description)).map((t) => t.description));
    expectNothingPrivate(ran.all);
  });

  it("refuses when hosted naming is off, in the demo, or when the key file cannot be used, and sends nothing", async () => {
    const m = model();
    const off = await run(["--go"], {}, m.post);
    expect([off.code, off.err[0]]).toEqual([2, "refused: Hosted naming is off. It is switched on with FINANCE_VIEW_HOSTED_NAMING=on and FINANCE_VIEW_OPENROUTER_KEY_FILE (docs/private-instance.md)."]);
    const demo = await run(["--go"], { ...hostedOn, FV_DEMO: "true" }, m.post);
    expect([demo.code, demo.err[0]]).toEqual([2, "refused: This is the demo. It never sends anything to a model."]);
    chmodSync(keyFile, 0o644);
    const readable = await run(["--go"], hostedOn, m.post);
    expect([readable.code, readable.err[0]]).toEqual([2, "refused: The key file can be read by others on this machine. It must be readable by its owner only (chmod 600)."]);
    const noFile = await run(["--go"], { FINANCE_VIEW_HOSTED_NAMING: "on" }, m.post);
    expect([noFile.code, noFile.err[0]]).toEqual([2, "refused: FINANCE_VIEW_OPENROUTER_KEY_FILE is not set."]);
    expect(m.asked).toEqual([]);
    for (const ran of [off, demo, readable, noFile]) expectNothingPrivate(ran.all);
  });

  it("refuses an argument it does not know without repeating one that may be a key, and a database inside the repository", async () => {
    const m = model();
    const pasted = await run([KEY], hostedOn, m.post);
    expect([pasted.code, pasted.err[0]]).toEqual([2, "refused: An argument is not an option here. The only one is --go."]);
    const unknown = await run(["--all"], hostedOn, m.post);
    expect([unknown.code, unknown.err[0]]).toEqual([2, "refused: --all is not an option here. The only one is --go."]);
    const inside = await run(["--go"], { ...hostedOn, PGLITE_DIR: path.join(root, "db") }, m.post);
    expect([inside.code, inside.err[0]]).toEqual([2, "refused: PGLITE_DIR points inside the repository. Real data and credentials are kept outside it."]);
    expect(m.asked).toEqual([]);
    expectNothingPrivate([pasted.all, unknown.all, inside.all].join("\n"));
  });
});

// ---- a sync by hand, and the daily sync --------------------------------------------------------

const unix = (iso: string) => Date.parse(iso) / 1000;
const CHOICES: AccountChoices = { "ACT-3": { name: "Everyday Checking", type: "checking" } };

/** Stands in for the Bridge: one account, and the transactions posted inside the window asked for. */
function bridge(transactions: [id: string, day: string, description: string][]): Fetch {
  return async (url) => {
    const query = new URL(url).searchParams;
    const [start, end] = [Number(query.get("start-date")), Number(query.get("end-date"))];
    const inside = transactions.filter(([, day]) => unix(`${day}T12:00:00Z`) >= start && unix(`${day}T12:00:00Z`) < end);
    return {
      status: 200,
      json: async () => ({
        errlist: [],
        connections: [{ conn_id: "c1", org_name: "Harbor Bank (invented)" }],
        accounts: [{ id: "ACT-3", name: "Everyday Checking", conn_id: "c1", currency: "USD", balance: "100.00", "balance-date": unix("2026-06-01T12:00:00Z"), transactions: inside.map(([id, day, description]) => ({ id, posted: unix(`${day}T12:00:00Z`), amount: "-4.50", description })) }],
      }),
    };
  };
}

describe("npm run sync with hosted naming on", () => {
  const setup = () => {
    const accessFile = path.join(data, "access-url");
    const accountsFile = path.join(data, "accounts.json");
    writeFileSync(accessFile, `${ACCESS_URL}\n`, { mode: 0o600 });
    writeFileSync(accountsFile, JSON.stringify(CHOICES));
    return { FINANCE_VIEW_SIMPLEFIN_ACCESS_FILE: accessFile, FINANCE_VIEW_SIMPLEFIN_ACCOUNTS_FILE: accountsFile, PGLITE_DIR: path.join(data, "db") };
  };
  const run = async (env: Record<string, string>, post: Post): Promise<Ran> => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await sync({ args: [], env, cwd: root, out: (l) => out.push(l), err: (l) => err.push(l), fetch: bridge([["t1", "2026-06-10", DESCRIPTIONS[0]!], ["t2", "2026-06-11", DESCRIPTIONS[2]!], ["t3", "2026-06-12", DESCRIPTIONS[3]!]]), today: "2026-06-15", post });
    return { code, out, err, all: [...out, ...err].join("\n") };
  };

  it("names what the list cannot through the model, and adds one line of counts", async () => {
    const m = model();
    const ran = await run({ ...setup(), ...hostedOn }, m.post);
    expect(ran.code).toBe(0);
    expect(ran.out[0]).toContain("3 new transaction(s), 0 already here, 0 transfer(s) linked, 2 named by rules, 1 waiting for review");
    expect(ran.out[1]).toBe("hosted naming: 2 description(s) sent in 1 request(s)");
    expect(ran.err).toEqual([]);
    expect(m.asked).toEqual([["INVENTED NOODLE BAR 4471", "POS DEBIT PURCHASE"]]);
    expectNothingPrivate(ran.all);
  });

  it("completes when the model refuses every request: the transactions wait for review", async () => {
    const ran = await run({ ...setup(), ...hostedOn }, model(402).post);
    expect(ran.code).toBe(0);
    expect(ran.out[0]).toContain("3 new transaction(s), 0 already here, 0 transfer(s) linked, 1 named by rules, 2 waiting for review");
    expect(ran.out[1]).toBe("hosted naming: 2 description(s) sent in 1 request(s), 1 with no usable answer (HTTP 402)");
    expectNothingPrivate(ran.all);
  });

  it("without the opt-in sends nothing, and with an unusable key file says why and syncs with the list alone", async () => {
    const m = model();
    const off = await run(setup(), m.post);
    expect(off.code).toBe(0);
    expect(off.all).not.toContain("hosted naming");
    rmSync(path.join(data, "db"), { recursive: true, force: true });
    chmodSync(keyFile, 0o640);
    const unusable = await run({ ...setup(), ...hostedOn }, m.post);
    expect(unusable.code).toBe(0);
    expect(unusable.err).toEqual(["hosted naming is not used: The key file can be read by others on this machine. It must be readable by its owner only (chmod 600)."]);
    expect(unusable.out[0]).toContain("1 named by rules, 2 waiting for review");
    expect(m.asked).toEqual([]);
    expectNothingPrivate([off.all, unusable.all].join("\n"));
  });
});

describe("npm run import:statements with hosted naming on", () => {
  const ACCOUNT = "simplefin:checking";
  /** Six payments, in the synced history and in the file, so the file is placed on the account. */
  const PAYMENTS: [day: string, cents: number][] = [
    ["2026-06-01", -1_42],
    ["2026-06-02", -2_42],
    ["2026-06-03", -44_27],
    ["2026-06-04", -5_00],
    ["2026-06-05", -60_00],
    ["2026-06-06", -9_50],
  ];

  const setup = async () => {
    const folder = path.join(data, "statements");
    const dbDir = path.join(data, "statements-db");
    mkdirSync(folder);
    // Five of the file's rows are the noodle bar and one is a bare card payment.
    const rows = PAYMENTS.map(([day, cents], i) => `<STMTTRN><DTPOSTED>${day.replace(/-/g, "")}<TRNAMT>${(cents / 100).toFixed(2)}<FITID>f-${i}<NAME>${i === 5 ? DESCRIPTIONS[2] : DESCRIPTIONS[0]}</STMTTRN>`);
    writeFileSync(
      path.join(folder, "checking.ofx"),
      `OFXHEADER:100\nDATA:OFXSGML\nVERSION:102\nENCODING:USASCII\nCHARSET:NONE\n\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKACCTFROM><ACCTID>000111-S0009<BANKTRANLIST>${rows.join("")}</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>\n`,
    );
    const h = await openDb({ url: "", dir: dbDir });
    try {
      await h.db.insert(accounts).values({ id: ACCOUNT, name: "Checking (invented)", institution: "Harbor Bank (invented)", type: "checking", class: "asset", source: "synced", lastUpdatedAt: new Date("2026-06-30T00:00:00Z"), sortOrder: 1 });
      await ingest(h.db, { transactions: PAYMENTS.map(([postedOn, amountCents], i) => ({ accountId: ACCOUNT, externalId: `s-${i}`, postedOn, amountCents, description: DESCRIPTIONS[1]!, balanceCents: null })) }, new FakeNamingProvider());
    } finally {
      await h.close();
    }
    return { folder, dbDir };
  };
  const run = async (args: string[], env: Record<string, string>, post: Post): Promise<Ran> => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await importStatements({ args, env, cwd: root, out: (l) => out.push(l), err: (l) => err.push(l), post });
    return { code, out, err, all: [...out, ...err].join("\n") };
  };
  const rebuilt = async (dir: string) => {
    const h = await openDb({ url: "", dir });
    try {
      return await h.db
        .select({ description: bankTransactions.originalDescription, amountCents: bankTransactions.amountCents, name: annotations.readableName, status: annotations.status })
        .from(bankTransactions)
        .leftJoin(annotations, eq0(annotations.transactionId, bankTransactions.id))
        .orderBy(asc(bankTransactions.postedOn));
    } finally {
      await h.close();
    }
  };

  it("the check sends nothing; the rebuild names what the list cannot through the model, and adds one line of counts", async () => {
    const s = await setup();
    const m = model();
    const env = { PGLITE_DIR: s.dbDir, ...hostedOn };

    const check = await run([s.folder], env, m.post);
    expect(check.code).toBe(0);
    expect(check.all).toContain("Nothing was written. This was the check.");
    expect(check.all).not.toContain("hosted naming");
    expect(m.asked).toEqual([]);

    const into = path.join(data, "rebuilt");
    const ran = await run([s.folder, "--into", into, "--go"], env, m.post);
    expect(ran.code).toBe(0);
    expect(ran.err).toEqual([]);
    expect(ran.all).toContain("REBUILT: 6 transaction(s) written");
    expect(ran.out).toContain("hosted naming: 2 description(s) sent in 1 request(s)");
    // Each distinct description from the files went once, and the synced history's own description not at all.
    expect(m.asked).toEqual([["INVENTED NOODLE BAR 4471", "POS DEBIT PURCHASE"]]);
    const rows = await rebuilt(into);
    expect(rows.map((t) => [t.name, t.status])).toEqual([...Array.from({ length: 5 }, () => ["Invented Noodle Bar", "provider"]), [null, "needs_review"]]);
    // The bank's side of every row is what the file held.
    expect(rows.map((t) => [t.description, t.amountCents])).toEqual(PAYMENTS.map(([, cents], i) => [i === 5 ? DESCRIPTIONS[2] : DESCRIPTIONS[0], cents]));
    expectNothingPrivate(ran.all.replaceAll(into, ""));
  });

  it("completes when the model refuses, and with an unusable key file says why and rebuilds with the list alone", async () => {
    const s = await setup();
    const env = { PGLITE_DIR: s.dbDir, ...hostedOn };

    const refused = await run([s.folder, "--into", path.join(data, "rebuilt-a"), "--go"], env, model(402).post);
    expect(refused.code).toBe(0);
    expect(refused.out).toContain("hosted naming: 2 description(s) sent in 1 request(s), 1 with no usable answer (HTTP 402)");
    expect((await rebuilt(path.join(data, "rebuilt-a"))).map((t) => t.status)).toEqual(Array.from({ length: 6 }, () => "needs_review"));

    chmodSync(keyFile, 0o640);
    const m = model();
    const unusable = await run([s.folder, "--into", path.join(data, "rebuilt-b"), "--go"], env, m.post);
    expect(unusable.code).toBe(0);
    expect(unusable.err).toEqual(["hosted naming is not used: The key file can be read by others on this machine. It must be readable by its owner only (chmod 600)."]);
    expect(unusable.all).toContain("REBUILT: 6 transaction(s) written");
    expect(m.asked).toEqual([]);

    const off = await run([s.folder, "--into", path.join(data, "rebuilt-c"), "--go"], { PGLITE_DIR: s.dbDir }, m.post);
    expect(off.code).toBe(0);
    expect(off.all).not.toContain("hosted naming");
    expect(m.asked).toEqual([]);
  });
});

describe("the daily sync with hosted naming on", () => {
  const ACCESS = parseAccessUrl(ACCESS_URL);
  const transactions: [string, string, string][] = [["t1", "2026-06-02", DESCRIPTIONS[0]!], ["t2", "2026-06-02", DESCRIPTIONS[2]!]];

  const instance = async () => {
    const accessFile = path.join(data, "access-url");
    const accountsFile = path.join(data, "accounts.json");
    writeFileSync(accessFile, `${ACCESS_URL}\n`, { mode: 0o600 });
    writeFileSync(accountsFile, JSON.stringify(CHOICES));
    const env = { FINANCE_VIEW_SIMPLEFIN_ACCESS_FILE: accessFile, FINANCE_VIEW_SIMPLEFIN_ACCOUNTS_FILE: accountsFile, ...hostedOn };
    const h = await openTestDb();
    // The first sync, by hand, the day before: after it the app's own syncs are ordinary ones.
    await syncSimplefin(h.db, { access: ACCESS, choices: CHOICES, fetch: bridge([]), provider: new FakeNamingProvider(), today: "2026-06-01" });
    return { h, env };
  };

  const logged = () => {
    const lines: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((...args) => void lines.push(args.join(" ")));
    const error = vi.spyOn(console, "error").mockImplementation((...args) => void lines.push(args.join(" ")));
    return { lines, restore: () => (log.mockRestore(), error.mockRestore()) };
  };

  it("calls the model for what the list cannot name, and logs counts only", async () => {
    const { h, env } = await instance();
    const console_ = logged();
    try {
      const m = model();
      expect(await runAutoSync({ db: h.db, env, cwd: root, now: () => new Date("2026-06-03T09:00:00Z"), fetch: bridge(transactions), post: m.post })).toBe("synced");
      expect(m.asked).toEqual([["INVENTED NOODLE BAR 4471", "POS DEBIT PURCHASE"]]);
      const rows = await h.db.select({ name: annotations.readableName, status: annotations.status }).from(annotations).orderBy(asc(annotations.transactionId));
      expect(rows).toEqual([{ name: "Invented Noodle Bar", status: "provider" }, { name: null, status: "needs_review" }]);
      expect(console_.lines).toEqual(["auto-sync: hosted naming: 2 description(s) sent in 1 request(s)"]);
    } finally {
      console_.restore();
      await h.close();
    }
  });

  it("a model that fails stops nothing: the sync is recorded as synced, and the key is in no log, status or stored value", async () => {
    const { h, env } = await instance();
    const console_ = logged();
    try {
      const failing: Post = async () => Promise.reject(new Error(`request with Bearer ${KEY} failed`));
      expect(await runAutoSync({ db: h.db, env, cwd: root, now: () => new Date("2026-06-03T09:00:00Z"), fetch: bridge(transactions), post: failing })).toBe("synced");
      expect((await readSyncStatus(h.db))?.kind).toBe("synced");
      expect(await h.db.$count(bankTransactions)).toBe(2);
      expect(await h.db.select({ status: annotations.status }).from(annotations)).toEqual([{ status: "needs_review" }, { status: "needs_review" }]);
      expect(console_.lines).toEqual(["auto-sync: hosted naming: 2 description(s) sent in 1 request(s), 1 with no usable answer (no connection)"]);
      const everythingKept = JSON.stringify(await h.db.select().from(householdMeta));
      expectNothingPrivate([...console_.lines, everythingKept].join("\n"));
    } finally {
      console_.restore();
      await h.close();
    }
  });

  it("with the opt-in and a key file it cannot use, the app says why once at start, without the key, and syncs with the list alone", async () => {
    const { h, env } = await instance();
    const console_ = logged();
    const g = globalThis as unknown as { __fvAutoSyncTimer?: ReturnType<typeof setInterval> };
    try {
      chmodSync(keyFile, 0o644);
      const m = model();
      startAutoSync(h.db, { env, cwd: root, now: () => new Date("2026-06-03T09:00:00Z"), fetch: bridge(transactions), post: m.post });
      await vi.waitFor(async () => expect((await readSyncStatus(h.db))?.kind).toBe("synced"));
      expect(console_.lines[0]).toBe("Hosted naming is on and is not used: The key file can be read by others on this machine. It must be readable by its owner only (chmod 600).");
      expect(m.asked).toEqual([]);
      expectNothingPrivate(console_.lines.join("\n"));
    } finally {
      clearInterval(g.__fvAutoSyncTimer);
      g.__fvAutoSyncTimer = undefined;
      console_.restore();
      await h.close();
    }
  });
});
