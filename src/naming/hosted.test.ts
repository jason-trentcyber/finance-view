import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { asc } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openTestDb, type DbHandle } from "@/db/client";
import { accounts, annotations, balances, bankTransactions } from "@/db/schema";
import { ingest, type IngestionBatch } from "@/ingest/ingest";
import { hostedNamingAsked, instanceNaming, KEY_FILE_SETTING } from "./hosted";
import { describeReport } from "./model";
import { HOSTED_MODEL, OPENROUTER_URL, OpenRouterClient, type Post } from "./openrouter";
import { MerchantListProvider } from "./provider";

// Issue #3: hosted naming is off by default, and when on sends description text only.
// Everything here is invented: the key, the folders, the account and every transaction. Nothing contacts a network.

const KEY = "sk-or-invented-0000-not-a-real-key";

let scratch: string;
/** Stands in for the instance's checkout. */
let root: string;
/** Where the instance's own files live: outside the checkout. */
let data: string;
let keyFile: string;

const fetchSpy = vi.fn(() => {
  throw new Error("a real network request was attempted");
});

beforeAll(() => vi.stubGlobal("fetch", fetchSpy));
afterAll(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  scratch = mkdtempSync(path.join(os.tmpdir(), "finance-view-3-"));
  root = path.join(scratch, "repo");
  data = path.join(scratch, "data");
  mkdirSync(path.join(root, ".git"), { recursive: true });
  mkdirSync(data);
  keyFile = path.join(data, "openrouter-key");
  writeFileSync(keyFile, `${KEY}\n`, { mode: 0o600 });
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

const on = () => ({ FINANCE_VIEW_HOSTED_NAMING: "on", [KEY_FILE_SETTING]: keyFile });

interface Sent {
  url: string;
  headers: Record<string, string>;
  body: string;
}

/** Stands in for OpenRouter: remembers every request, and answers each description as `answer` says. */
function capture(answer: (description: string, position: number) => Record<string, unknown> = (_, i) => ({ i, sure: false })) {
  const sent: Sent[] = [];
  const post: Post = async (url, init) => {
    sent.push({ url, headers: init.headers, body: init.body });
    const descriptions = JSON.parse((JSON.parse(init.body) as { messages: { content: string }[] }).messages[1]!.content) as string[];
    const content = JSON.stringify(descriptions.map((d, k) => answer(d, k + 1)));
    return { status: 200, json: async () => ({ choices: [{ message: { role: "assistant", content } }] }) };
  };
  return { sent, post };
}

describe("check 8: hosted processing is off by default", () => {
  it("with nothing set, the provider is the built-in list alone and nothing is sent", async () => {
    const { sent, post } = capture();
    const naming = instanceNaming({}, root, post);
    expect(naming).toMatchObject({ hosted: null, problem: null });
    expect(naming.provider).toBeInstanceOf(MerchantListProvider);
    expect(await naming.provider.suggest([{ description: "INVENTED CAFE 4471" }])).toEqual([{ confident: false }]);
    expect(sent).toEqual([]);
  });

  it("a key file alone does not switch it on, and neither does off", async () => {
    for (const setting of [undefined, "", "off"]) {
      const { sent, post } = capture();
      const naming = instanceNaming({ FINANCE_VIEW_HOSTED_NAMING: setting, [KEY_FILE_SETTING]: keyFile }, root, post);
      expect(naming, String(setting)).toMatchObject({ hosted: null, problem: null });
      await naming.provider.suggest([{ description: "INVENTED CAFE 4471" }]);
      expect(sent).toEqual([]);
    }
  });

  it("a value that is neither on nor off is a problem that is said, and stays off", async () => {
    for (const setting of ["true", "ON", "yes", "1"]) {
      const { sent, post } = capture();
      const naming = instanceNaming({ FINANCE_VIEW_HOSTED_NAMING: setting, [KEY_FILE_SETTING]: keyFile }, root, post);
      expect(naming.hosted, setting).toBeNull();
      expect(naming.problem, setting).toBe("FINANCE_VIEW_HOSTED_NAMING must be on or off. Hosted naming stays off.");
      await naming.provider.suggest([{ description: "INVENTED CAFE 4471" }]);
      expect(sent).toEqual([]);
    }
  });

  it("the demo ignores both settings, whatever they say", async () => {
    for (const demo of ["true", "1", "nonsense"]) {
      const { sent, post } = capture();
      expect(hostedNamingAsked({ ...on(), FV_DEMO: demo })).toBe(false);
      const naming = instanceNaming({ ...on(), FV_DEMO: demo }, root, post);
      expect(naming, demo).toMatchObject({ hosted: null, problem: null });
      expect(naming.provider).toBeInstanceOf(MerchantListProvider);
      await naming.provider.suggest([{ description: "INVENTED CAFE 4471" }]);
      expect(sent).toEqual([]);
    }
  });
});

describe("the key file is refused the way the members file is", () => {
  const refused = (env: Record<string, string | undefined>) => {
    const { sent, post } = capture();
    const naming = instanceNaming(env, root, post);
    expect(naming.hosted).toBeNull();
    expect(naming.provider).toBeInstanceOf(MerchantListProvider);
    expect(sent).toEqual([]);
    return naming.problem;
  };

  it("on with no key file named", () => {
    expect(refused({ FINANCE_VIEW_HOSTED_NAMING: "on" })).toBe("FINANCE_VIEW_OPENROUTER_KEY_FILE is not set.");
  });

  it("a relative path", () => {
    expect(refused({ ...on(), [KEY_FILE_SETTING]: "../data/openrouter-key" })).toBe("FINANCE_VIEW_OPENROUTER_KEY_FILE must be an absolute path.");
  });

  it("a file inside the checkout, directly or through a link", () => {
    const inside = path.join(root, "openrouter-key");
    writeFileSync(inside, KEY, { mode: 0o600 });
    expect(refused({ ...on(), [KEY_FILE_SETTING]: inside })).toBe("FINANCE_VIEW_OPENROUTER_KEY_FILE points inside the repository. The key file is kept outside it.");
    expect(refused({ ...on(), [KEY_FILE_SETTING]: path.join(root, "..secrets") })).toContain("points inside the repository");
    const link = path.join(data, "looks-outside");
    symlinkSync(root, link);
    expect(refused({ ...on(), [KEY_FILE_SETTING]: path.join(link, "openrouter-key") })).toContain("points inside the repository");
  });

  it("a file others on the machine can read", () => {
    for (const mode of [0o644, 0o640, 0o604]) {
      chmodSync(keyFile, mode);
      expect(refused(on()), mode.toString(8)).toBe("The key file can be read by others on this machine. It must be readable by its owner only (chmod 600).");
    }
  });

  it("a file that is missing, is a folder or a link, or holds no key", () => {
    expect(refused({ ...on(), [KEY_FILE_SETTING]: path.join(data, "absent") })).toBe("The key file cannot be read.");
    expect(refused({ ...on(), [KEY_FILE_SETTING]: data })).toBe("The key file is not a regular file.");
    const link = path.join(data, "key-link");
    symlinkSync(keyFile, link);
    expect(refused({ ...on(), [KEY_FILE_SETTING]: link })).toBe("The key file is not a regular file.");
    for (const contents of ["", "short", `${KEY}\nInjected-Header: x`, "two words here"]) {
      writeFileSync(keyFile, contents, { mode: 0o600 });
      expect(refused(on()), JSON.stringify(contents)).toBe("The key file does not hold a key.");
    }
  });

  it("no refusal repeats the key", () => {
    chmodSync(keyFile, 0o644);
    expect(refused(on())).not.toContain(KEY);
    writeFileSync(keyFile, `${KEY} ${KEY}`, { mode: 0o600 });
    expect(refused(on())).not.toContain(KEY);
  });
});

// The transactions of one invented account. Every amount, day, balance and identifier is a value that appears
// nowhere in the descriptions, the prompt or the category list, so finding one in a request means it was sent.
const ACCOUNT = "acct-PRIVATE-7731";
const BATCH: IngestionBatch = {
  transactions: [
    { accountId: ACCOUNT, externalId: "ext-PRIVATE-90817", postedOn: "2026-03-14", amountCents: -483_917, description: "INVENTED HARDWARE SUPPLY", balanceCents: 6_152_839 },
    { accountId: ACCOUNT, externalId: "ext-PRIVATE-90818", postedOn: "2026-03-15", amountCents: -27_163, description: "INVENTED NOODLE BAR", balanceCents: 6_125_676 },
    { accountId: ACCOUNT, externalId: "ext-PRIVATE-90819", postedOn: "2026-03-16", amountCents: -5_849, description: "STARBUCKS STORE 08812", balanceCents: 6_119_827 },
    { accountId: ACCOUNT, externalId: "ext-PRIVATE-90820", postedOn: "2026-03-17", amountCents: -91_357, description: "POS DEBIT PURCHASE", balanceCents: 6_028_470 },
  ],
  balances: [{ accountId: ACCOUNT, asOf: "2026-03-31", balanceCents: 6_028_470, source: "statement" }],
};
/** Every way one of those values could be written. None may be in a request. */
const NEVER_SENT = [
  ACCOUNT, "PRIVATE", "7731", "90817", "90818", "90819", "90820",
  "2026-03", "03/14", "3/14", "20260314", "03-14", "March",
  "483917", "4839.17", "4,839.17", "27163", "271.63", "5849", "58.49", "91357", "913.57",
  "6152839", "61528.39", "61,528.39", "6125676", "6119827", "6028470", "60284.70", "60,284.70",
  "Invented Bank", "Everyday Checking", "checking",
];

async function freshInstance(): Promise<DbHandle> {
  const h = await openTestDb();
  await h.db.insert(accounts).values({ id: ACCOUNT, name: "Everyday Checking", institution: "Invented Bank", type: "checking", class: "asset", source: "synced", lastUpdatedAt: new Date("2026-03-31T00:00:00Z") });
  return h;
}

const bankRecord = (db: DbHandle["db"]) =>
  db
    .select({ accountId: bankTransactions.accountId, externalId: bankTransactions.externalId, postedOn: bankTransactions.postedOn, amountCents: bankTransactions.amountCents, description: bankTransactions.originalDescription, balanceCents: bankTransactions.originalBalanceCents })
    .from(bankTransactions)
    .orderBy(asc(bankTransactions.id));

describe("check 8: when on, hosted processing sends the description text only", () => {
  it("the outbound request holds the descriptions and the category list: no amount, date, balance or account identifier", async () => {
    const h = await freshInstance();
    try {
      const { sent, post } = capture((d, i) => (d.includes("NOODLE") ? { i, sure: true, name: "Invented Noodle Bar", category: "dining" } : { i, sure: false }));
      const naming = instanceNaming(on(), root, post);
      expect(naming.problem).toBeNull();
      const result = await ingest(h.db, BATCH, naming.provider);
      expect(result).toMatchObject({ inserted: 4, named: 2, needsReview: 2 });

      expect(sent).toHaveLength(1);
      const [request] = sent;
      expect(request!.url).toBe(OPENROUTER_URL);
      expect(Object.keys(request!.headers).sort()).toEqual(["Authorization", "Content-Type"]);
      expect(request!.headers.Authorization).toBe(`Bearer ${KEY}`);
      // The whole of what was sent, read as text: none of the bank's figures or identifiers, in any spelling.
      for (const value of NEVER_SENT) expect(request!.body, value).not.toContain(value);
      expect(request!.body).not.toContain(KEY);

      // And read as a request: a model, two fixed numbers and two messages, the second holding the descriptions and nothing else.
      const body = JSON.parse(request!.body) as { model: string; messages: { role: string; content: string }[] };
      expect(Object.keys(body).sort()).toEqual(["max_tokens", "messages", "model", "temperature"]);
      expect(body.model).toBe(HOSTED_MODEL);
      expect(body.messages.map((m) => m.role)).toEqual(["system", "user"]);
      // The merchant list named the coffee shop, so its description was not sent at all.
      expect(JSON.parse(body.messages[1]!.content)).toEqual(["INVENTED HARDWARE SUPPLY", "INVENTED NOODLE BAR", "POS DEBIT PURCHASE"]);
      // The first message is the same fixed text for any transactions: it cannot carry anything of theirs.
      const { sent: other, post: otherPost } = capture();
      await instanceNaming(on(), root, otherPost).provider.suggest([{ description: "A DIFFERENT DESCRIPTION" }]);
      expect((JSON.parse(other[0]!.body) as typeof body).messages[0]).toEqual(body.messages[0]);
    } finally {
      await h.close();
    }
  });

  it("a confident answer is stored as a guess a person can see and change, and an unsure one waits for review", async () => {
    const h = await freshInstance();
    try {
      const { post } = capture((d, i) => (d.includes("NOODLE") ? { i, sure: true, name: "Invented Noodle Bar", category: "dining" } : d.includes("HARDWARE") ? { i, sure: true, name: "Invented Hardware", category: "hardware-stores" } : { i, sure: false }));
      await ingest(h.db, BATCH, instanceNaming(on(), root, post).provider);
      const rows = await h.db.select({ name: annotations.readableName, category: annotations.categoryId, status: annotations.status, ruleId: annotations.ruleId }).from(annotations).orderBy(asc(annotations.transactionId));
      expect(rows).toEqual([
        // A category that is not one of the product's counts as unsure.
        { name: null, category: null, status: "needs_review", ruleId: null },
        { name: "Invented Noodle Bar", category: "dining", status: "provider", ruleId: null },
        { name: "Starbucks", category: "dining", status: "provider", ruleId: null },
        { name: null, category: null, status: "needs_review", ruleId: null },
      ]);
    } finally {
      await h.close();
    }
  });
});

describe("check 7: a model never writes an amount, date or balance", () => {
  it("a completion that tries to leaves the bank's record exactly as it arrived", async () => {
    const h = await freshInstance();
    try {
      const { sent, post } = capture((d, i) => ({
        i,
        sure: true,
        name: `Renamed ${i}`,
        category: "dining",
        amount: "0.01",
        amountCents: 1,
        amount_cents: 1,
        date: "1999-01-01",
        postedOn: "1999-01-01",
        posted_on: "1999-01-01",
        balance: "0.00",
        balanceCents: 0,
        originalBalanceCents: 0,
        originalDescription: `REWRITTEN ${d}`,
        description: `REWRITTEN ${d}`,
        accountId: "another-account",
        transactionId: 1,
      }));
      await ingest(h.db, BATCH, instanceNaming(on(), root, post).provider);
      expect(sent).toHaveLength(1);

      // The model's names were taken, so the completion was read: this is not passing because it was thrown away.
      const named = await h.db.select({ name: annotations.readableName, status: annotations.status }).from(annotations).orderBy(asc(annotations.transactionId));
      expect(named.map((n) => n.name)).toEqual(["Renamed 1", "Renamed 2", "Starbucks", "Renamed 3"]);
      // Amount, date, balance, description, account and identifier: each as the bank sent it.
      expect(await bankRecord(h.db)).toEqual(BATCH.transactions);
      expect(await h.db.select({ accountId: balances.accountId, asOf: balances.asOf, balanceCents: balances.balanceCents, source: balances.source }).from(balances)).toEqual(BATCH.balances);
      // What was stored beside it is a name, a category, a status and no rule: there is no other column to write.
      expect(Object.keys((await h.db.select().from(annotations))[0]!).sort()).toEqual(["categoryId", "readableName", "ruleId", "status", "transactionId"]);
    } finally {
      await h.close();
    }
  });
});

describe("failure names nothing and stops nothing, and the key is in nothing that is shown", () => {
  const failing: [string, Post, string][] = [
    ["refused with 401", async () => ({ status: 401, json: async () => ({ error: { message: `No auth credentials for ${KEY}` } }) }), "HTTP 401"],
    ["out of credit", async () => ({ status: 402, json: async () => ({}) }), "HTTP 402"],
    ["a server error", async () => ({ status: 503, json: async () => ({}) }), "HTTP 503"],
    ["no connection", async () => Promise.reject(new Error(`connect failed with Bearer ${KEY}`)), "no connection"],
    ["a timeout", async () => Promise.reject(Object.assign(new Error("aborted"), { name: "TimeoutError" })), "timed out"],
    ["a body that is not JSON", async () => ({ status: 200, json: async () => Promise.reject(new SyntaxError(KEY)) }), "answer that is not JSON"],
    ["an answer with no text", async () => ({ status: 200, json: async () => ({ choices: [{ message: { content: null, refusal: "no" } }] }) }), "answer with no text"],
    ["a refusal in words", async () => ({ status: 200, json: async () => ({ choices: [{ message: { content: `I can't help with that. ${KEY}` } }] }) }), "unreadable answer"],
  ];

  it.each(failing)("%s: the import completes, the transactions wait for review, and the reason is a few fixed words", async (_, post, reason) => {
    const h = await freshInstance();
    try {
      const naming = instanceNaming(on(), root, post);
      const result = await ingest(h.db, BATCH, naming.provider);
      // The merchant list still named its one; the three the model was asked about wait.
      expect(result).toMatchObject({ inserted: 4, named: 1, needsReview: 3 });
      const report = naming.hosted!.report();
      expect(report).toEqual({ requests: 1, descriptions: 3, failures: [reason] });
      expect(describeReport(report)).not.toContain(KEY);
      expect(JSON.stringify(report)).not.toContain(KEY);
    } finally {
      await h.close();
    }
  });

  it("the client and the provider do not show the key when printed or serialised", () => {
    const naming = instanceNaming(on(), root, capture().post);
    const client = new OpenRouterClient(KEY, capture().post);
    for (const thing of [naming, naming.provider, naming.hosted, client]) {
      expect(JSON.stringify(thing)).not.toContain(KEY);
      expect(String(thing)).not.toContain(KEY);
      expect(JSON.stringify(Object.entries(thing as object))).not.toContain(KEY);
    }
  });
});
