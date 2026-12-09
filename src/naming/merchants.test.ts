import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CATEGORIES, getCategory } from "@/domain/categories";
import { MERCHANT_FIXTURE } from "./merchants.fixture";
import { findMerchant, looksLikeNotAPurchase, merchantWords, MERCHANTS } from "./merchants";
import { MerchantListProvider } from "./provider";

// Issue #59: the built-in list of well-known merchants. Naming by rules: no model, no network.

const guess = (description: string) => {
  const m = findMerchant(description);
  return m ? { name: m.name, categoryId: m.categoryId } : null;
};

describe("the merchant list itself", () => {
  it("has at least 150 merchants, spread across the spending categories, each in a category that exists", () => {
    expect(MERCHANTS.length).toBeGreaterThanOrEqual(150);
    for (const merchant of MERCHANTS) {
      expect(getCategory(merchant.categoryId)?.kind, merchant.name).toBe("spending");
      expect(merchant.patterns.length, merchant.name).toBeGreaterThan(0);
    }
    const used = new Set(MERCHANTS.map((m) => m.categoryId));
    const spending = CATEGORIES.filter((c) => c.kind === "spending").map((c) => c.id);
    // Every spending category but Fees, which banks charge rather than merchants.
    expect(spending.filter((c) => !used.has(c))).toEqual(["fees"]);
  });

  it("names each merchant by each of its own patterns, so no pattern is shadowed or refused", () => {
    for (const merchant of MERCHANTS) {
      for (const pattern of merchant.patterns) {
        const description = `${pattern.replace(/#/g, "4471")} SPRINGFIELD IL`;
        expect(guess(description), description).toEqual({ name: merchant.name, categoryId: merchant.categoryId });
      }
    }
  });

  it("gives every merchant one name, and no two merchants the same pattern", () => {
    const names = MERCHANTS.map((m) => m.name);
    expect(new Set(names).size).toBe(names.length);
    const patterns = MERCHANTS.flatMap((m) => m.patterns.map((p) => merchantWords(p.replace(/#/g, "0")).join(" ")));
    expect(patterns.filter((p, i) => patterns.indexOf(p) !== i)).toEqual([]);
  });
});

describe("reading a description", () => {
  it("drops apostrophes, reads every other mark as a space and splits letters from digits", () => {
    expect(merchantWords("MCDONALD'S F12345")).toEqual(["MCDONALDS", "F", "12345"]);
    expect(merchantWords("TST*SHAKE SHACK")).toEqual(["TST", "SHAKE", "SHACK"]);
    expect(merchantWords("BP#9534781CIRCLE K")).toEqual(["BP", "9534781", "CIRCLE", "K"]);
    expect(merchantWords("  ")).toEqual([]);
  });

  it("gives the same answer for the same description every time", () => {
    for (const row of MERCHANT_FIXTURE) expect(guess(row.description)).toEqual(guess(row.description));
  });
});

describe("check 1: a merchant found inside another word", () => {
  it("does not find the fuel company in SHELLFISH or the retailer in TARGETED", () => {
    expect(guess("SHELLFISH MARKET")).toBeNull();
    expect(guess("TARGETED MEDIA")).toBeNull();
    expect(guess("SHELL OIL 57444")).toEqual({ name: "Shell", categoryId: "transport" });
    expect(guess("TARGET 00012345")).toEqual({ name: "Target", categoryId: "shopping" });
  });

  it("needs a store number after a name that is also an ordinary word", () => {
    expect(guess("THE SHELL SHACK")).toBeNull();
    expect(guess("SUBWAY SERIES TICKETS")).toBeNull();
    expect(guess("SUBWAY 00123456 FARGO ND")).toEqual({ name: "Subway", categoryId: "dining" });
  });
});

describe("check 2: a card payment, loan payment or transfer guessed as spending", () => {
  const notPurchases = [
    "TARGET CARD SRVC PAYMENT 1234",
    "AMAZON CORP SYF PAYMNT 4567",
    "COSTCO CITI CARD AUTOPAY 260101",
    "WALMART CAPITAL ONE ONLINE PMT",
    "APPLECARD GSBANK PAYMENT 1234567",
    "BEST BUY CREDIT CARD EPAY",
    "FIDELITY BROKERAGE TRANSFER TO STARBUCKS STOCK",
    "SCHWAB MONEYLINK XFER HOME DEPOT",
    "HOME DEPOT LOAN SERVICING",
    "TARGET CORP PAYROLL DIR DEP 0091",
    "ATM WITHDRAWAL SHELL 0412",
  ];

  it("leaves each unnamed even though it contains a company on the list", () => {
    for (const d of notPurchases) {
      expect(looksLikeNotAPurchase(d), d).toBe(true);
      expect(guess(d), d).toBeNull();
    }
  });

  it("still names a purchase the bank calls a recurring payment, and a debit-card purchase", () => {
    expect(guess("RECURRING PAYMENT AUTHORIZED ON 11/14 NETFLIX.COM LOS GATOS CA")).toEqual({ name: "Netflix", categoryId: "subscriptions" });
    expect(guess("DBT CRD 0412 COSTCO WHSE #0113 RENTON WA")).toEqual({ name: "Costco", categoryId: "groceries" });
    // A recurring payment to a card issuer is still a card payment.
    expect(guess("RECURRING PAYMENT CHASE CARD 4471 TARGET")).toBeNull();
  });
});

describe("which merchant wins", () => {
  it("the longest pattern, so a supermarket's fuel station is Transport", () => {
    expect(guess("COSTCO WHSE #0113")).toEqual({ name: "Costco", categoryId: "groceries" });
    expect(guess("COSTCO GAS #0113")).toEqual({ name: "Costco Gas", categoryId: "transport" });
    expect(guess("DOORDASH DASHPASS")).toEqual({ name: "DoorDash DashPass", categoryId: "subscriptions" });
    expect(guess("DOORDASH ORDER 123")).toEqual({ name: "DoorDash", categoryId: "dining" });
  });

  it("nobody, when two merchants are named equally plainly", () => {
    expect(guess("KROGER PUBLIX 0412")).toBeNull();
  });

  it("the delivery service, always, when it names a restaurant or store too, however long that name is", () => {
    expect(guess("DD *DOORDASH CHIPOTLE")).toEqual({ name: "DoorDash", categoryId: "dining" });
    expect(guess("DOORDASH*THE CHEESECAKE FACTORY")).toEqual({ name: "DoorDash", categoryId: "dining" });
    expect(guess("UBER *EATS TEXAS ROADHOUSE")).toEqual({ name: "Uber Eats", categoryId: "dining" });
    expect(guess("INSTACART*WHOLE FOODS MARKET")).toEqual({ name: "Instacart", categoryId: "groceries" });
    // The service's own longer pattern still wins over its shorter one.
    expect(guess("DOORDASH DASHPASS")).toEqual({ name: "DoorDash DashPass", categoryId: "subscriptions" });
  });
});

describe("check 7: a request leaving the machine", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("the provider makes no network call", async () => {
    const fetchSpy = vi.fn(() => {
      throw new Error("the merchant list made a network request");
    });
    vi.stubGlobal("fetch", fetchSpy);
    const answers = await new MerchantListProvider().suggest(MERCHANT_FIXTURE.map((r) => ({ description: r.description })));
    expect(answers).toHaveLength(MERCHANT_FIXTURE.length);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("the list imports nothing that could make one", () => {
    for (const file of ["merchants.ts", "provider.ts"]) {
      const source = readFileSync(path.join(import.meta.dirname, file), "utf8");
      const imports = [...source.matchAll(/^import .* from "([^"]+)";$/gm)].map((m) => m[1]);
      expect(imports.every((i) => i === "@/domain/categories" || i === "./merchants"), `${file}: ${imports.join(", ")}`).toBe(true);
      expect(source).not.toMatch(/\bfetch\(|XMLHttpRequest|node:(http|https|net|dns)|WebSocket/);
    }
  });
});

describe("check 8: coverage on bank formats, not just easy input", () => {
  it("has at least 60 invented descriptions, at least 15 of which must stay unnamed", () => {
    expect(MERCHANT_FIXTURE.length).toBeGreaterThanOrEqual(60);
    expect(MERCHANT_FIXTURE.filter((r) => r.name === null).length).toBeGreaterThanOrEqual(15);
  });

  it.each(MERCHANT_FIXTURE.map((r) => [r.description, r] as const))("%s", async (_, row) => {
    const [answer] = await new MerchantListProvider().suggest([{ description: row.description }]);
    if (row.name === null) expect(answer).toEqual({ confident: false });
    else expect(answer).toEqual({ confident: true, readableName: row.name, categoryId: row.categoryId });
  });
});
