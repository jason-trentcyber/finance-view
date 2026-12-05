import { eq, min, notLike, and } from "drizzle-orm";
import type { Db } from "@/db/client";
import { isMarkedSynthetic } from "@/db/safety";
import { accounts, bankTransactions } from "@/db/schema";
import type { IsoDate } from "@/domain/dates";
import type { NamingProvider } from "@/naming/provider";
import { ingest, type IngestResult } from "./ingest";
import { parseCents, SimplefinError } from "./simplefin";

/**
 * Reading a statement file a person downloaded from their bank, in OFX (also
 * sold as QFX and QBO; the three differ by a tag this does not read). File
 * import is the first source in ADR-0003. Its use here is history: a bank
 * aggregator only holds what it has seen since the account was connected, and
 * a statement file reaches further back.
 *
 * Nothing here contacts anything. The file is read, and the bank's text,
 * amount and date go in as they are written.
 */
export class OfxError extends Error {}

export interface OfxTransaction {
  /** The bank's own id for the transaction, unique within the account. */
  fitId: string;
  postedOn: IsoDate;
  amountCents: number;
  description: string;
}

export interface OfxStatement {
  /** The account number as the file gives it. Used only to tell a person which file this is, by its last characters. */
  accountNumber: string | null;
  transactions: OfxTransaction[];
}

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&apos;": "'", "&quot;": '"', "&nbsp;": " " };

/** The value after `<TAG>`, up to the end of the line or the next tag. Works for OFX 1 (no closing tags) and OFX 2 (closing tags). */
function field(block: string, tag: string): string | null {
  const m = new RegExp(`<${tag}>([^<\\r\\n]*)`, "i").exec(block);
  if (!m) return null;
  const value = m[1]!.replace(/&(amp|lt|gt|apos|quot|nbsp);/gi, (e) => ENTITIES[e.toLowerCase()] ?? e).trim();
  return value === "" ? null : value;
}

function dateOfOfx(raw: string, where: string): IsoDate {
  const m = /^(\d{4})(\d{2})(\d{2})/.exec(raw);
  const iso = m ? `${m[1]}-${m[2]}-${m[3]}` : "";
  if (!m || Number.isNaN(Date.parse(`${iso}T00:00:00Z`)) || new Date(`${iso}T00:00:00Z`).toISOString().slice(0, 10) !== iso) {
    throw new OfxError(`${where} has a date that cannot be read.`);
  }
  return iso;
}

/**
 * The transactions in an OFX file. A transaction without an id, a date or an
 * amount stops the whole file: half a statement is not imported.
 */
export function parseOfx(text: string): OfxStatement {
  if (!/<OFX>/i.test(text)) throw new OfxError("This is not an OFX file.");
  const statements = text.match(/<(?:CC)?STMTRS>/gi) ?? [];
  if (statements.length > 1) throw new OfxError("This file holds more than one account. Download one account at a time.");
  // Each transaction runs from its opening tag to its closing tag, or to the end of the list when a file leaves that out.
  const blocks = text
    .split(/<STMTTRN>/i)
    .slice(1)
    .map((piece) => piece.split(/<\/STMTTRN>|<\/BANKTRANLIST>/i)[0]!);
  const transactions: OfxTransaction[] = [];
  const seen = new Set<string>();
  blocks.forEach((block, i) => {
    const where = `Transaction ${i + 1} in the file`;
    const fitId = field(block, "FITID");
    const posted = field(block, "DTPOSTED");
    const amount = field(block, "TRNAMT");
    if (!fitId) throw new OfxError(`${where} has no id.`);
    if (!posted) throw new OfxError(`${where} has no date.`);
    if (!amount) throw new OfxError(`${where} has no amount.`);
    if (seen.has(fitId)) throw new OfxError(`${where} repeats the id of an earlier one.`);
    seen.add(fitId);
    let amountCents: number;
    try {
      amountCents = parseCents(amount);
    } catch (error) {
      if (error instanceof SimplefinError) throw new OfxError(`${where} has an amount that cannot be read.`);
      throw error;
    }
    // The memo is the fuller of the two; the name is the same text cut shorter.
    const description = field(block, "MEMO") ?? field(block, "NAME") ?? "";
    transactions.push({ fitId, postedOn: dateOfOfx(posted, where), amountCents, description });
  });
  if (transactions.length === 0) throw new OfxError("This file has no transactions in it.");
  return { accountNumber: field(text, "ACCTID"), transactions };
}

/** The id a statement-file transaction is stored under. It cannot collide with an aggregator's id for the same account. */
export function ofxExternalId(fitId: string): string {
  return `ofx:${fitId}`;
}

export interface OfxImportResult extends IngestResult {
  inFile: number;
  /** In the file but on or after the first day the account's synced history covers, so left to the sync. */
  leftToSync: number;
  /** The first day the account's synced history covers, or null when it has none. */
  syncedFrom: IsoDate | null;
  /** The dates of what was offered for import, or null when nothing was. */
  from: IsoDate | null;
  to: IsoDate | null;
}

/**
 * Imports a statement file's history into one account that is already here.
 *
 * Only transactions dated before the account's first synced transaction go in.
 * The same payment has one id in the bank's file and another at the
 * aggregator, so on days both cover there is no way to tell that two records
 * are one; importing them would count the money twice. The cost is that a
 * transaction on the first synced day itself that the aggregator missed is
 * not picked up from the file.
 *
 * Importing the same file again, or an overlapping one, changes nothing.
 */
export async function importOfx(db: Db, options: { statement: OfxStatement; accountId: string; provider: NamingProvider }): Promise<OfxImportResult> {
  if (await isMarkedSynthetic(db)) throw new OfxError("This database holds the synthetic household. Real statements are not imported into it.");
  const [account] = await db.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, options.accountId));
  if (!account) throw new OfxError("No account here has that id.");

  const [earliest] = await db
    .select({ first: min(bankTransactions.postedOn) })
    .from(bankTransactions)
    .where(and(eq(bankTransactions.accountId, account.id), notLike(bankTransactions.externalId, "ofx:%")));
  const syncedFrom = earliest?.first ?? null;

  const wanted = options.statement.transactions.filter((t) => syncedFrom === null || t.postedOn < syncedFrom);
  const dates = wanted.map((t) => t.postedOn).sort();
  const result = await ingest(
    db,
    {
      transactions: wanted.map((t) => ({
        accountId: account.id,
        externalId: ofxExternalId(t.fitId),
        postedOn: t.postedOn,
        amountCents: t.amountCents,
        description: t.description,
        balanceCents: null,
      })),
    },
    options.provider,
  );
  return {
    ...result,
    inFile: options.statement.transactions.length,
    leftToSync: options.statement.transactions.length - wanted.length,
    syncedFrom,
    from: dates[0] ?? null,
    to: dates.at(-1) ?? null,
  };
}
