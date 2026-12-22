import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { MERCHANT_LIST_VERSION, MERCHANTS, NOT_A_PURCHASE, PURCHASE_PREFIXES, type Merchant } from "./merchants";

// Issue #83: a change to what the merchant list answers from cannot ship without bumping its version.
// Naming by rules (docs/AI-GOVERNANCE.md): ordinary tests, no eval evidence.

/**
 * The pinned pair. Both move together: when the list changes, bump
 * MERCHANT_LIST_VERSION in merchants.ts (so every instance runs the one-time
 * pass over its waiting transactions again) and replace the hash below with the
 * one the failing test prints. The version is a value someone writes, never
 * derived from this hash at runtime.
 */
const PINNED_VERSION = "1";
const PINNED_HASH = "490c93f466b06ed4e2cac871ae7428685ec8ae38563d3e59b1aebc0318aa2ca1";

interface ListContents {
  readonly merchants: readonly Merchant[];
  readonly notAPurchase: readonly string[];
  readonly prefixes: readonly string[];
}

/**
 * A hash of the list's values, not of its file's text: each merchant is rebuilt
 * with its fields in a fixed order, so formatting, comments and property order
 * in merchants.ts cannot move it. The order of the merchants and of a merchant's
 * patterns is kept, because it can decide which merchant answers.
 */
export function hashList({ merchants, notAPurchase, prefixes }: ListContents): string {
  const canonical = JSON.stringify([
    merchants.map((m) => [m.name, m.categoryId, [...m.patterns], m.delivers === true]),
    [...notAPurchase],
    [...prefixes],
  ]);
  return createHash("sha256").update(canonical).digest("hex");
}

/** What the pin test says. Null when the version and the list agree with the pinned pair. */
function pinProblem(version: string, list: ListContents, pinned = { version: PINNED_VERSION, hash: PINNED_HASH }): string | null {
  const hash = hashList(list);
  const listChanged = hash !== pinned.hash;
  const versionChanged = version !== pinned.version;
  if (listChanged === versionChanged) return null;
  if (listChanged) {
    return [
      "The merchant list changed (a merchant, a pattern, a not-a-purchase word or a bank prefix) but MERCHANT_LIST_VERSION did not.",
      `Bump MERCHANT_LIST_VERSION in src/naming/merchants.ts (now "${version}") so instances check their waiting transactions again,`,
      `then set PINNED_VERSION to the new version and PINNED_HASH to "${hash}" in src/naming/merchants.version.test.ts.`,
    ].join(" ");
  }
  return [
    `MERCHANT_LIST_VERSION is "${version}" but the pinned version is "${pinned.version}", and the list is unchanged.`,
    "A bump without a list change makes every instance run the pass for nothing. Revert the version,",
    "or if the bump is meant, say what changed and update PINNED_VERSION and PINNED_HASH together.",
  ].join(" ");
}

const LIST: ListContents = { merchants: MERCHANTS, notAPurchase: NOT_A_PURCHASE, prefixes: PURCHASE_PREFIXES };

/** The list with its first merchant replaced by `edit(first)`. */
function editFirst(edit: (first: Merchant) => Merchant): ListContents {
  const first = MERCHANTS[0];
  if (!first) throw new Error("the merchant list is empty");
  return { ...LIST, merchants: [edit(first), ...MERCHANTS.slice(1)] };
}

describe("the merchant list's version is pinned to what it answers from", () => {
  it("the version and the list match the pinned pair", () => {
    expect(pinProblem(MERCHANT_LIST_VERSION, LIST)).toBeNull();
  });

  it("the pinned version is the one instances already store (merchant_list_pass = 1)", () => {
    expect(PINNED_VERSION).toBe("1");
  });

  it("check 1: one pattern added to one merchant, version and hash left alone, fails and says what to do", () => {
    const changed = editFirst((first) => ({ ...first, patterns: [...first.patterns, "A NEW PATTERN"] }));
    const problem = pinProblem(MERCHANT_LIST_VERSION, changed);
    expect(problem).toContain("Bump MERCHANT_LIST_VERSION");
    expect(problem).toContain("PINNED_HASH");
  });

  it("check 2: one not-a-purchase word added, version and hash left alone, fails the same way", () => {
    const changed = { ...LIST, notAPurchase: [...NOT_A_PURCHASE, "A NEW WORD"] };
    const problem = pinProblem(MERCHANT_LIST_VERSION, changed);
    expect(problem).toContain("Bump MERCHANT_LIST_VERSION");
    expect(problem).toContain("PINNED_HASH");
  });

  it("a bank prefix changed, version and hash left alone, fails the same way", () => {
    const problem = pinProblem(MERCHANT_LIST_VERSION, { ...LIST, prefixes: [...PURCHASE_PREFIXES, "A NEW PREFIX"] });
    expect(problem).toContain("Bump MERCHANT_LIST_VERSION");
  });

  it("a merchant's name, category or delivery flag changed fails too", () => {
    const edits: Array<[string, (first: Merchant) => Merchant]> = [
      ["name", (f) => ({ ...f, name: `${f.name} X` })],
      ["category", (f) => ({ ...f, categoryId: f.categoryId === "dining" ? "groceries" : "dining" })],
      ["delivery flag", (f) => (f.delivers ? { name: f.name, categoryId: f.categoryId, patterns: f.patterns } : { ...f, delivers: true })],
    ];
    for (const [what, edit] of edits) {
      expect(pinProblem(MERCHANT_LIST_VERSION, editFirst(edit)), what).toContain("Bump MERCHANT_LIST_VERSION");
    }
  });

  it("check 3: a version bump with the list unchanged fails, so the pair cannot drift apart either way", () => {
    const problem = pinProblem("2", LIST);
    expect(problem).toContain("the list is unchanged");
  });

  it("a list change together with a bump and the new hash passes", () => {
    const changed = { ...LIST, notAPurchase: [...NOT_A_PURCHASE, "A NEW WORD"] };
    expect(pinProblem("2", changed, { version: "2", hash: hashList(changed) })).toBeNull();
  });

  it("check 4: property order and the shape of the values do not move the hash; the list's values do", () => {
    const reordered: ListContents = {
      prefixes: [...PURCHASE_PREFIXES],
      notAPurchase: [...NOT_A_PURCHASE],
      merchants: MERCHANTS.map((m) => {
        // Properties written in the opposite order, and a delivery flag spelled out or left off.
        const out: Record<string, unknown> = {};
        if (m.delivers) out.delivers = true;
        out.patterns = [...m.patterns];
        out.categoryId = m.categoryId;
        out.name = m.name;
        return out as unknown as Merchant;
      }),
    };
    expect(hashList(reordered)).toBe(hashList(LIST));
    const withFalseFlag = { ...LIST, merchants: MERCHANTS.map((m) => ({ ...m, delivers: m.delivers ?? (false as unknown as undefined) })) };
    expect(hashList(withFalseFlag)).toBe(hashList(LIST));
    expect(hashList({ ...LIST, notAPurchase: [...NOT_A_PURCHASE, "X"] })).not.toBe(hashList(LIST));
  });
});
