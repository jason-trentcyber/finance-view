import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDb } from "@/db/client";
import { accounts, bankTransactions } from "@/db/schema";
import { ingest } from "@/ingest/ingest";
import { outsideRepository, SimplefinError, type Fetch } from "@/ingest/simplefin";
import { FakeNamingProvider } from "@/naming/provider";
import { claim, type ClaimFetch } from "./claim";
import { importStatements } from "./import-statements";
import { sync } from "./sync";

// Issue #67: the three commands that work on real data, on their successful paths as well as their refusals.
// Everything here is invented: the folders, the credential, the accounts and every transaction. Nothing contacts a network.

const SECRET_USER = "demo-user-67";
const SECRET_PASSWORD = "demo-secret-pw-67";
const ACCESS_URL = `https://${SECRET_USER}:${SECRET_PASSWORD}@bridge.example.test/simplefin`;
const SYNCED_DESCRIPTION = "INVENTED CAFE 4471 SPRINGFIELD";
const FILE_DESCRIPTION = "INVENTED GROCER 8812 SPRINGFIELD";
/** Nothing a command prints may hold any of these. */
const NEVER_PRINTED = [SECRET_USER, SECRET_PASSWORD, SYNCED_DESCRIPTION, FILE_DESCRIPTION, "INVENTED CAFE", "INVENTED GROCER"];

let scratch: string;
/** Stands in for the repository's root: everything the commands are given is outside it. */
let root: string;
/** Where the private instance's files live: outside the root. */
let data: string;

beforeEach(() => {
  scratch = mkdtempSync(path.join(os.tmpdir(), "finance-view-67-"));
  root = path.join(scratch, "repo");
  data = path.join(scratch, "data");
  mkdirSync(root);
  mkdirSync(data);
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

interface Ran {
  code: number;
  out: string[];
  err: string[];
  all: string;
}

function writers() {
  const out: string[] = [];
  const err: string[] = [];
  const result = (code: number): Ran => ({ code, out, err, all: [...out, ...err].join("\n") });
  return { out, err, result };
}

/** Check 8: no transaction text and no part of the credential in anything a command printed. */
function expectNothingPrivate(ran: Ran) {
  for (const text of NEVER_PRINTED) expect(ran.all, text).not.toContain(text);
}

const unix = (day: string) => Date.parse(`${day}T12:00:00Z`) / 1000;

// ---- check 1: the path check ------------------------------------------------------------------

describe("check 1: a name beginning with two dots inside the repository", () => {
  const check = (value: string) => outsideRepository("X", { X: value }, root);

  it("refuses ..name and ..data/db, which are inside the repository", () => {
    expect(() => check(path.join(root, "..secrets"))).toThrow("points inside the repository");
    expect(() => check(path.join(root, "..data", "db"))).toThrow("points inside the repository");
    expect(() => check(path.join(root, "..", ".."))).not.toThrow();
  });

  it("still refuses the root itself and anything under it", () => {
    expect(() => check(root)).toThrow("points inside the repository");
    expect(() => check(path.join(root, "data", "db"))).toThrow("points inside the repository");
  });

  it("still accepts a path beside the repository and an absolute path outside it", () => {
    expect(check(path.join(root, "..", "elsewhere"))).toBe(path.join(scratch, "elsewhere"));
    expect(check(path.join(data, "db"))).toBe(path.join(data, "db"));
    expect(() => outsideRepository("X", {}, root)).toThrow(SimplefinError);
  });
});

// ---- check 2: the claim -----------------------------------------------------------------------

describe("check 2: the claim", () => {
  it("writes the access file readable by its owner only, and prints no part of the credential", async () => {
    const tokenFile = path.join(data, "setup-token");
    const accessFile = path.join(data, "access-url");
    writeFileSync(tokenFile, `${Buffer.from("https://bridge.example.test/simplefin/claim/DEMO67").toString("base64")}\n`);
    const asked: { url: string; method: string }[] = [];
    const fetchFn: ClaimFetch = async (url, init) => {
      asked.push({ url: url.href, method: init.method });
      return { status: 200, text: async () => `${ACCESS_URL}\n` };
    };
    const w = writers();
    const code = await claim({
      args: [],
      env: { FINANCE_VIEW_SIMPLEFIN_SETUP_TOKEN_FILE: tokenFile, FINANCE_VIEW_SIMPLEFIN_ACCESS_FILE: accessFile },
      cwd: root,
      out: (l) => w.out.push(l),
      err: (l) => w.err.push(l),
      fetch: fetchFn,
    });
    const ran = w.result(code);

    expect(ran.code).toBe(0);
    expect(asked).toEqual([{ url: "https://bridge.example.test/simplefin/claim/DEMO67", method: "POST" }]);
    expect(readFileSync(accessFile, "utf8")).toBe(`${ACCESS_URL}\n`);
    expect(statSync(accessFile).mode & 0o777).toBe(0o600);
    expect(ran.out.join("\n")).toContain("claimed: the access URL for bridge.example.test");
    expectNothingPrivate(ran);

    // A second claim does not overwrite the credential, and asks nothing of the Bridge.
    const again = writers();
    const secondCode = await claim({ args: [], env: { FINANCE_VIEW_SIMPLEFIN_SETUP_TOKEN_FILE: tokenFile, FINANCE_VIEW_SIMPLEFIN_ACCESS_FILE: accessFile }, cwd: root, out: (l) => again.out.push(l), err: (l) => again.err.push(l), fetch: fetchFn });
    expect(secondCode).toBe(2);
    expect(asked).toHaveLength(1);
    expect(readFileSync(accessFile, "utf8")).toBe(`${ACCESS_URL}\n`);
  });

  it("saves nothing when the Bridge answers with something that is not an access URL", async () => {
    const tokenFile = path.join(data, "setup-token");
    const accessFile = path.join(data, "access-url");
    writeFileSync(tokenFile, Buffer.from("https://bridge.example.test/simplefin/claim/DEMO67").toString("base64"));
    const w = writers();
    const code = await claim({
      args: [],
      env: { FINANCE_VIEW_SIMPLEFIN_SETUP_TOKEN_FILE: tokenFile, FINANCE_VIEW_SIMPLEFIN_ACCESS_FILE: accessFile },
      cwd: root,
      out: (l) => w.out.push(l),
      err: (l) => w.err.push(l),
      fetch: async () => ({ status: 200, text: async () => "<html>maintenance</html>" }),
    });
    expect(code).toBe(2);
    expect(existsSync(accessFile)).toBe(false);
  });
});

// ---- checks 3 and 4: the sync -----------------------------------------------------------------

const TODAY = "2026-06-15";

/** A stand-in for the Bridge: one invented checking account with one transaction, and the problems it is told to report. */
function bridge(problems: string[] = []): Fetch {
  return async (url) => {
    // Like the real Bridge, a window holds only the transactions posted inside it.
    const query = new URL(url).searchParams;
    const [start, end] = [Number(query.get("start-date")), Number(query.get("end-date"))];
    const posted = unix("2026-06-10");
    return {
      status: 200,
      json: async () => ({
      errlist: problems.map((msg) => ({ msg })),
      connections: [{ conn_id: "c1", org_name: "Harbor Bank (invented)" }],
      accounts: [
        {
          id: "ACT-67",
          name: "Everyday Checking",
          conn_id: "c1",
          currency: "USD",
          balance: "100.00",
          "balance-date": unix("2026-06-14"),
          transactions: posted >= start && posted < end ? [{ id: "tx-67-1", posted, amount: "-4.50", description: SYNCED_DESCRIPTION }] : [],
        },
      ],
    }),
    };
  };
}

function syncSetup() {
  const accessFile = path.join(data, "access-url");
  const accountsFile = path.join(data, "accounts.json");
  const dbDir = path.join(data, "db");
  writeFileSync(accessFile, `${ACCESS_URL}\n`, { mode: 0o600 });
  const env = { FINANCE_VIEW_SIMPLEFIN_ACCESS_FILE: accessFile, FINANCE_VIEW_SIMPLEFIN_ACCOUNTS_FILE: accountsFile, PGLITE_DIR: dbDir };
  const run = async (fetchFn: Fetch, args: string[] = []): Promise<Ran> => {
    const w = writers();
    const code = await sync({ args, env, cwd: root, out: (l) => w.out.push(l), err: (l) => w.err.push(l), fetch: fetchFn, today: TODAY });
    return w.result(code);
  };
  const stored = async () => {
    const h = await openDb({ url: "", dir: dbDir });
    try {
      return (await h.db.select().from(bankTransactions)).length;
    } finally {
      await h.close();
    }
  };
  return { accountsFile, run, stored };
}

describe("check 3: a first sync", () => {
  it("writes an accounts file holding a guess for each account, exits 3 and imports nothing", async () => {
    const s = syncSetup();
    const ran = await s.run(bridge());

    expect(ran.code).toBe(3);
    expect(ran.out.join("\n")).toContain("1 account(s) need a type before anything is imported");
    expect(JSON.parse(readFileSync(s.accountsFile, "utf8"))).toEqual({ "ACT-67": { name: "Harbor Bank (invented): Everyday Checking", type: expect.any(String) } });
    expect(statSync(s.accountsFile).mode & 0o777).toBe(0o600);
    expect(await s.stored()).toBe(0);
    expectNothingPrivate(ran);
  });
});

describe("check 4: an ordinary sync", () => {
  it("prints the counts line and exits 0 once the accounts file is filled in", async () => {
    const s = syncSetup();
    writeFileSync(s.accountsFile, JSON.stringify({ "ACT-67": { name: "Everyday Checking", type: "checking" } }));
    const ran = await s.run(bridge());

    expect(ran.code).toBe(0);
    expect(ran.out.join("\n")).toMatch(/^synced \d{4}-\d{2}-\d{2} to \d{4}-\d{2}-\d{2} in \d+ request\(s\): 1 account\(s\), 1 new transaction\(s\), 0 already here/);
    expect(await s.stored()).toBe(1);
    expectNothingPrivate(ran);
  });

  it("exits 4 and prints the Bridge's own words when the Bridge reports a problem", async () => {
    const s = syncSetup();
    writeFileSync(s.accountsFile, JSON.stringify({ "ACT-67": { name: "Everyday Checking", type: "checking" } }));
    const ran = await s.run(bridge(["Harbor Bank (invented) needs you to sign in again"]));

    expect(ran.code).toBe(4);
    expect(ran.out.join("\n")).toContain("SimpleFIN reported 1 problem(s); the next sync will ask for the same days again:");
    expect(ran.out.join("\n")).toContain("  - Harbor Bank (invented) needs you to sign in again");
    expectNothingPrivate(ran);
  });

  it("refuses, naming nothing secret, when the access file holds no URL", async () => {
    const s = syncSetup();
    writeFileSync(path.join(data, "access-url"), "not a url\n");
    const ran = await s.run(bridge());
    expect(ran.code).toBe(2);
    expect(ran.err.join("\n")).toContain("refused: The SimpleFIN access file does not hold a URL.");
  });
});

// ---- checks 5 to 7: the statements import -----------------------------------------------------

const CHECKING = "simplefin:checking";
/** Six payments, in the synced history and in the file: enough in common for the file to be placed on the account. */
const PAYMENTS: [day: string, cents: number][] = [
  ["2026-06-01", -1_42],
  ["2026-06-02", -2_42],
  ["2026-06-03", -44_27],
  ["2026-06-04", -5_00],
  ["2026-06-05", -60_00],
  ["2026-06-06", -9_50],
];

function ofxFile(): string {
  const rows = PAYMENTS.map(([day, cents], i) => `<STMTTRN><DTPOSTED>${day.replace(/-/g, "")}<TRNAMT>${(cents / 100).toFixed(2)}<FITID>f-${i}<NAME>${FILE_DESCRIPTION}</STMTTRN>`);
  return `OFXHEADER:100\nDATA:OFXSGML\nVERSION:102\nENCODING:USASCII\nCHARSET:NONE\n\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKACCTFROM><ACCTID>000111-S0009<BANKTRANLIST>${rows.join("")}</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>\n`;
}

async function statementsSetup() {
  const folder = path.join(data, "statements");
  const dbDir = path.join(data, "statements-db");
  const into = path.join(data, "rebuilt");
  mkdirSync(folder);
  writeFileSync(path.join(folder, "checking.ofx"), ofxFile());

  const h = await openDb({ url: "", dir: dbDir });
  try {
    await h.db.insert(accounts).values({
      id: CHECKING,
      name: "Checking (invented)",
      institution: "Harbor Bank (invented)",
      type: "checking",
      class: "asset",
      source: "synced",
      lastUpdatedAt: new Date("2026-06-30T00:00:00Z"),
      sortOrder: 1,
    });
    await ingest(
      h.db,
      { transactions: PAYMENTS.map(([postedOn, amountCents], i) => ({ accountId: CHECKING, externalId: `s-${i}`, postedOn, amountCents, description: SYNCED_DESCRIPTION, balanceCents: null })) },
      new FakeNamingProvider(),
    );
  } finally {
    await h.close();
  }

  const run = async (args: string[]): Promise<Ran> => {
    const w = writers();
    const code = await importStatements({ args, env: { PGLITE_DIR: dbDir }, cwd: root, out: (l) => w.out.push(l), err: (l) => w.err.push(l) });
    return w.result(code);
  };
  const countIn = async (dir: string) => {
    const r = await openDb({ url: "", dir });
    try {
      return (await r.db.select().from(bankTransactions)).length;
    } finally {
      await r.close();
    }
  };
  return { folder, dbDir, into, run, countIn };
}

describe("check 5: the statements check", () => {
  it("with one placeable file exits 0 and writes nothing", async () => {
    const s = await statementsSetup();
    const before = readdirSync(data).sort();
    const ran = await s.run([s.folder]);

    expect(ran.code).toBe(0);
    expect(ran.out.join("\n")).toContain("checking.ofx: 6 transaction(s), 2026-06-01 to 2026-06-06, account ending 0009");
    expect(ran.out.join("\n")).toContain(`-> Harbor Bank (invented) · Checking (invented) (checking), 6 transaction(s) in common with what is synced`);
    expect(ran.out.join("\n")).toContain("Nothing was written. This was the check.");
    expect(readdirSync(data).sort()).toEqual(before);
    expect(await s.countIn(s.dbDir)).toBe(6);
    expectNothingPrivate(ran);
  });

  it("with a CSV beside it exits 3 and says the CSV was not read", async () => {
    const s = await statementsSetup();
    writeFileSync(path.join(s.folder, "export.csv"), `date,amount,description\n2026-06-01,-1.42,${FILE_DESCRIPTION}\n`);
    const ran = await s.run([s.folder]);

    expect(ran.code).toBe(3);
    expect(ran.out.join("\n")).toContain("NOT READ  export.csv: not an OFX, QFX or QBO file");
    expectNothingPrivate(ran);
  });
});

describe("check 6: history quietly left out", () => {
  it("--go with an unreadable file in the folder is refused, and the --into folder does not exist afterwards", async () => {
    const s = await statementsSetup();
    writeFileSync(path.join(s.folder, "export.csv"), "date,amount\n2026-06-01,-1.42\n");
    const ran = await s.run([s.folder, "--into", s.into, "--go"]);

    expect(ran.code).toBe(2);
    expect(ran.err.join("\n")).toContain("Every file in the folder has to be read and placed first");
    expect(existsSync(s.into)).toBe(false);
    expect(ran.out.join("\n")).not.toContain("REBUILT");
    expectNothingPrivate(ran);
  });
});

describe("check 7: the rebuild", () => {
  it("--go on a clean folder fills the new database with the number the TOTAL line gave, and a second --go into the same folder is refused", async () => {
    const s = await statementsSetup();
    const ran = await s.run([s.folder, "--into", s.into, "--go"]);

    expect(ran.code).toBe(0);
    const total = /TOTAL: .*; (\d+) transaction\(s\) in the rebuilt history/.exec(ran.out.join("\n"));
    expect(total).not.toBeNull();
    expect(Number(total![1])).toBe(6);
    expect(ran.out.join("\n")).toContain("REBUILT: 6 transaction(s) written");
    expect(await s.countIn(s.into)).toBe(Number(total![1]));
    // The database it was read from is as it was.
    expect(await s.countIn(s.dbDir)).toBe(6);
    expectNothingPrivate(ran);

    const second = await s.run([s.folder, "--into", s.into, "--go"]);
    expect(second.code).toBe(2);
    expect(second.err.join("\n")).toContain("The --into folder already exists");
    expect(await s.countIn(s.into)).toBe(6);
  });
});

// ---- check 8: transaction text ----------------------------------------------------------------

describe("check 8: transaction text printed", () => {
  it("no fixture description and no part of the credential appears in what the commands print on any path", async () => {
    const s = syncSetup();
    const results: Ran[] = [];
    results.push(await s.run(bridge()));
    writeFileSync(s.accountsFile, JSON.stringify({ "ACT-67": { name: "Everyday Checking", type: "checking" } }));
    results.push(await s.run(bridge()));
    results.push(await s.run(bridge(["Harbor Bank (invented) needs you to sign in again"])));
    results.push(await s.run(async () => ({ status: 500, json: async () => ({}) })));

    expect(results.map((r) => r.code)).toEqual([3, 0, 4, expect.any(Number)]);
    expect(results.some((r) => r.out.length > 0)).toBe(true);
    for (const ran of results) expectNothingPrivate(ran);

    const st = await statementsSetup();
    writeFileSync(path.join(st.folder, "export.csv"), `date,amount,description\n2026-06-01,-1.42,${FILE_DESCRIPTION}\n`);
    const refused = await st.run([st.folder, "--into", st.into, "--go"]);
    expect(refused.code).toBe(2);
    expectNothingPrivate(refused);
    rmSync(path.join(st.folder, "export.csv"));
    const rebuilt = await st.run([st.folder, "--into", st.into, "--go"]);
    expect(rebuilt.code).toBe(0);
    expectNothingPrivate(rebuilt);
  });
});
