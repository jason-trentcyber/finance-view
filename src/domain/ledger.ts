import type { IsoDate } from "./dates";

/** Plain data the money arithmetic works on. Loaded from the database, or built by hand in tests. */
export type AccountType =
  | "checking"
  | "savings"
  | "credit_card"
  | "brokerage"
  | "retirement"
  | "property"
  | "vehicle"
  | "mortgage"
  | "loan";

export interface LedgerAccount {
  id: string;
  name: string;
  institution: string;
  type: AccountType;
  class: "asset" | "liability";
  source: "synced" | "manual";
  /** ISO timestamp of the last successful update. */
  lastUpdatedAt: string;
}

export interface LedgerTransaction {
  id: number;
  accountId: string;
  postedOn: IsoDate;
  amountCents: number;
  originalDescription: string;
  readableName: string | null;
  categoryId: string | null;
  status: "rule" | "manual" | "provider" | "needs_review" | null;
  /** Set when this transaction is one side of a move between the household's own accounts. */
  transferKind: "transfer" | "card_payment" | "contribution" | null;
  /** The transaction on the other side of that move, or null. */
  transferWith: number | null;
  /** Transactions a person has said this one is not a transfer with. Never offered as its other side again. */
  notTransferWith: readonly number[];
}

export interface LedgerBalance {
  accountId: string;
  asOf: IsoDate;
  balanceCents: number;
  source: "statement" | "manual";
}

export interface LedgerHolding {
  accountId: string;
  asOf: IsoDate;
  symbol: string;
  name: string;
  assetClass: string;
  quantity: number;
  priceCents: number;
  valueCents: number;
}

/** Accounts whose transactions make up cashflow: money the household spends from. */
export function isCashAccount(type: AccountType): boolean {
  return type === "checking" || type === "savings" || type === "credit_card";
}

export function isInvestmentAccount(type: AccountType): boolean {
  return type === "brokerage" || type === "retirement";
}
