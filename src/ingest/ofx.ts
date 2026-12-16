import type { IsoDate } from "@/domain/dates";
import { parseCents, SimplefinError } from "./simplefin";

/**
 * Reading a statement file a person downloaded from their bank, in OFX (also
 * sold as QFX and QBO; the three differ by a tag this does not read). File
 * import is the first source in ADR-0003. Its use is history: a bank
 * aggregator only holds what it has seen since the account was connected, and
 * a statement file reaches further back (see statements.ts).
 *
 * Nothing here contacts anything. The file is read, and the bank's text,
 * amount and date go in as they are written.
 */
export class OfxError extends Error {}

export interface OfxTransaction {
  /** The bank's own id for the transaction, unique within the account. Where the bank gave several transactions one id, the id followed by `~` and the amount in cents. */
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

/** How a file's bytes become text. `utf-8` and `iso-8859-1` are strict; `windows-1252` has a character for every byte. */
type Charset = "utf-8" | "windows-1252" | "iso-8859-1";

/** OFX 1 `CHARSET:` values and XML `encoding=` labels this reads, upper-cased. An ASCII declaration is absent from both: see `declared`. */
const CHARSETS: Record<string, Charset> = {
  "UTF-8": "utf-8",
  UTF8: "utf-8",
  "1252": "windows-1252",
  "WINDOWS-1252": "windows-1252",
  CP1252: "windows-1252",
  "ISO-8859-1": "iso-8859-1",
  "8859-1": "iso-8859-1",
  "ISO8859-1": "iso-8859-1",
  LATIN1: "iso-8859-1",
};
/** Declarations that say no more than ASCII. */
const ASCII = new Set(["USASCII", "US-ASCII", "ASCII", "NONE"]);

function unknown(what: string, value: string): OfxError {
  // The value is from the file's header, never from a transaction; it is cut short and kept to printable ASCII all the same.
  const shown = value.replace(/[^\x20-\x7e]/g, "?").slice(0, 20);
  return new OfxError(`The file declares the ${what} "${shown}", which this does not read.`);
}

/**
 * The charset a file's header declares, or null when it declares none or only
 * ASCII. OFX 2 says it in its XML declaration; OFX 1 in the `ENCODING:` and
 * `CHARSET:` lines before the first tag.
 */
function declared(bytes: Uint8Array): Charset | null {
  // The header is ASCII in every version, so reading its bytes one to one finds it whatever the rest of the file is in.
  let head = "";
  for (const b of bytes.subarray(0, 4096)) head += String.fromCharCode(b);
  head = head.replace(/^\xef\xbb\xbf/, "");
  const xml = /^\s*<\?xml\b([^>]*)\?>/i.exec(head);
  if (xml) {
    const encoding = /\bencoding\s*=\s*["']([^"']*)["']/i.exec(xml[1]!)?.[1]?.trim().toUpperCase();
    if (encoding === undefined || ASCII.has(encoding)) return null;
    const charset = CHARSETS[encoding];
    if (!charset) throw unknown("encoding", encoding);
    return charset;
  }
  const header = head.split("<")[0]!;
  const line = (key: string) => new RegExp(`^\\s*${key}:(.*)$`, "im").exec(header)?.[1]?.trim().toUpperCase();
  const encoding = line("ENCODING");
  if (encoding === "UTF-8") return "utf-8";
  if (encoding !== undefined && encoding !== "USASCII") throw unknown("encoding", encoding);
  const charset = line("CHARSET");
  if (charset === undefined || ASCII.has(charset)) return null;
  const known = CHARSETS[charset];
  if (!known) throw unknown("character set", charset);
  return known;
}

/**
 * A statement file's text from its bytes, in the encoding the file declares.
 *
 * A file that declares nothing, or only ASCII, is read as UTF-8 when its bytes
 * are valid UTF-8 and as Windows-1252 otherwise: ASCII reads the same in both,
 * and a byte outside it means the declaration did not say everything. A file
 * that declares UTF-8 and is not valid UTF-8, or declares an encoding this does
 * not know, is refused rather than guessed at.
 */
export function decodeOfx(bytes: Uint8Array): string {
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) {
    throw new OfxError("The file is in UTF-16, which this does not read.");
  }
  const charset = declared(bytes);
  if (charset === "iso-8859-1") {
    let text = "";
    for (const b of bytes) text += String.fromCharCode(b);
    return text;
  }
  if (charset === "windows-1252") return new TextDecoder("windows-1252").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    if (charset === "utf-8") throw new OfxError("The file declares UTF-8 but is not valid UTF-8.");
    return new TextDecoder("windows-1252").decode(bytes);
  }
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
  // Some card issuers give a fee the id of the purchase it was charged on. Every transaction
  // sharing an id is told apart by its amount, whatever order the file lists them in, so the
  // same pair gets the same ids from every download.
  const shared = new Set<string>();
  const once = new Set<string>();
  for (const block of blocks) {
    const id = field(block, "FITID");
    if (id) (once.has(id) ? shared : once).add(id);
  }
  const transactions: OfxTransaction[] = [];
  const seen = new Set<string>();
  blocks.forEach((block, i) => {
    const where = `Transaction ${i + 1} in the file`;
    const bankId = field(block, "FITID");
    const posted = field(block, "DTPOSTED");
    const amount = field(block, "TRNAMT");
    if (!bankId) throw new OfxError(`${where} has no id.`);
    if (!posted) throw new OfxError(`${where} has no date.`);
    if (!amount) throw new OfxError(`${where} has no amount.`);
    let amountCents: number;
    try {
      amountCents = parseCents(amount);
    } catch (error) {
      if (error instanceof SimplefinError) throw new OfxError(`${where} has an amount that cannot be read.`);
      throw error;
    }
    const fitId = shared.has(bankId) ? `${bankId}~${amountCents}` : bankId;
    // Same id and same amount: a row the file holds twice cannot be told from two payments, so it is not guessed at.
    if (seen.has(fitId)) throw new OfxError(`${where} repeats the id of an earlier one.`);
    seen.add(fitId);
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
