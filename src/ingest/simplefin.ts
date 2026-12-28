import path from "node:path";
import { addDays, type IsoDate } from "@/domain/dates";

/**
 * Reading from SimpleFIN Bridge, the bank aggregator chosen in ADR-0006. The
 * Bridge is read-only: the one request this module makes is GET /accounts.
 * Nothing here touches the database; `simplefin-sync.ts` does that.
 *
 * The access URL carries a user name and password. They are sent as a header
 * and never placed in a URL, a log line or an error message.
 */

/** The longest date range asked for in one request. The Bridge refuses more than 90 days and reports more than 45 as a problem. */
export const MAX_WINDOW_DAYS = 45;
/** The history asked for the first time an account is seen (REQUIREMENTS.md section 6). */
export const FIRST_SYNC_DAYS = 365;
/** A later sync starts this many days before the last one, so a late-posting transaction is not missed. */
export const OVERLAP_DAYS = 7;

export const ACCOUNT_TYPES = ["checking", "savings", "credit_card", "brokerage", "retirement", "mortgage", "loan"] as const;
export type SimplefinAccountType = (typeof ACCOUNT_TYPES)[number];

export class SimplefinError extends Error {}

/** A path named by an environment variable. It must be set, and must not point into the repository: real data and credentials are kept outside it. */
export function outsideRepository(name: string, env: Readonly<Record<string, string | undefined>>, root: string): string {
  const value = env[name];
  if (!value) throw new SimplefinError(`${name} is not set.`);
  const resolved = path.resolve(value);
  const relative = path.relative(path.resolve(root), resolved);
  // Only ".." as a whole path part leaves the repository: a file named "..secrets" is inside it.
  const leaves = relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
  if (!leaves) throw new SimplefinError(`${name} points inside the repository. Real data and credentials are kept outside it.`);
  return resolved;
}

export interface SimplefinAccess {
  /** The address without the credential, safe to show. */
  baseUrl: string;
  /** The value of the Authorization header. Never logged. */
  authorization: string;
  /** The pieces of the credential, kept only to strike them from any message. */
  secrets: string[];
}

/** Splits an access URL (`https://user:password@host/simplefin`) into an address and a header. */
export function parseAccessUrl(raw: string): SimplefinAccess {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new SimplefinError("The SimpleFIN access file does not hold a URL.");
  }
  if (url.protocol !== "https:") throw new SimplefinError("The SimpleFIN access URL must use https.");
  if (!url.username || !url.password) throw new SimplefinError("The SimpleFIN access URL has no user name and password in it.");
  const user = decodeURIComponent(url.username);
  const password = decodeURIComponent(url.password);
  const authorization = `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
  const baseUrl = `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  return { baseUrl, authorization, secrets: [url.username, url.password, user, password, authorization.slice(6)] };
}

/** Removes every piece of the credential from a message before it is thrown or printed. */
export function redact(message: string, access: SimplefinAccess): string {
  let out = message;
  for (const s of access.secrets) if (s) out = out.split(s).join("[removed]");
  return out;
}

/**
 * A decimal string from the Bridge as integer cents, without floating point.
 * A real fraction of a cent is refused, because rounding it would alter the amount.
 */
export function parseCents(text: string): number {
  const m = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(text.trim());
  if (!m) throw new SimplefinError(`"${text}" is not an amount.`);
  const fraction = m[3] ?? "";
  if (/[1-9]/.test(fraction.slice(2))) throw new SimplefinError(`"${text}" has a fraction of a cent.`);
  const cents = Number(m[2]) * 100 + Number(fraction.slice(0, 2).padEnd(2, "0"));
  // The database column is a 32-bit integer.
  if (!Number.isSafeInteger(cents) || cents > 2_147_483_647) throw new SimplefinError(`"${text}" is too large to store.`);
  return m[1] === "-" && cents !== 0 ? -cents : cents;
}

/** The calendar date of a Unix timestamp, in UTC like every other date here. */
export function dateOf(unixSeconds: number): IsoDate {
  return new Date(unixSeconds * 1000).toISOString().slice(0, 10);
}

function unixOf(date: IsoDate): number {
  return Date.parse(`${date}T00:00:00Z`) / 1000;
}

export interface SyncWindow {
  /** First day included. */
  from: IsoDate;
  /** First day not included, as the Bridge's end-date is. */
  until: IsoDate;
}

/** Splits [from, until) into consecutive windows no longer than the Bridge allows, with no gap and no overlap. */
export function windows(from: IsoDate, until: IsoDate): SyncWindow[] {
  if (from >= until) throw new SimplefinError(`Nothing to ask for between ${from} and ${until}.`);
  const out: SyncWindow[] = [];
  for (let start = from; start < until; ) {
    const end = addDays(start, MAX_WINDOW_DAYS) < until ? addDays(start, MAX_WINDOW_DAYS) : until;
    out.push({ from: start, until: end });
    start = end;
  }
  return out;
}

/** The range one sync asks for: a year the first time, and from a week before the last sync after that. */
export function syncRange(today: IsoDate, syncedThrough: IsoDate | null, firstSync: boolean): SyncWindow {
  const until = addDays(today, 1);
  const yearAgo = addDays(today, -FIRST_SYNC_DAYS);
  if (firstSync || !syncedThrough) return { from: yearAgo, until };
  const from = addDays(syncedThrough, -OVERLAP_DAYS);
  return { from: from < yearAgo ? yearAgo : from, until };
}

export interface SimplefinTransaction {
  externalId: string;
  postedOn: IsoDate;
  amountCents: number;
  description: string;
}

export interface SimplefinAccount {
  id: string;
  name: string;
  institution: string;
  /** As the Bridge reports it: a card that is owed on is usually negative. */
  balanceCents: number;
  balanceOn: IsoDate;
  transactions: SimplefinTransaction[];
}

export interface SimplefinData {
  accounts: SimplefinAccount[];
  /** Problems the Bridge reported, in its own words. A bank that needs signing in to again appears here. */
  errors: string[];
}

function record(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new SimplefinError(`The Bridge's answer has no ${what}.`);
  return value as Record<string, unknown>;
}

function text(value: unknown, what: string): string {
  if (typeof value !== "string" || value === "") throw new SimplefinError(`The Bridge's answer has no ${what}.`);
  return value;
}

function seconds(value: unknown, what: string): number {
  const n = typeof value === "string" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) throw new SimplefinError(`The Bridge's answer has no ${what}.`);
  return n;
}

/** Reads one /accounts answer. A shape this does not recognise is an error, never a guess. */
export function parseAccounts(body: unknown): SimplefinData {
  const root = record(body, "accounts");
  if (!Array.isArray(root.accounts)) throw new SimplefinError("The Bridge's answer has no accounts.");
  const errors = (Array.isArray(root.errlist) ? root.errlist : Array.isArray(root.errors) ? root.errors : []).map((e) =>
    typeof e === "string" ? e : String((e as { msg?: unknown }).msg ?? (e as { code?: unknown }).code ?? "unnamed error"),
  );
  const institutions = new Map<string, string>();
  for (const c of Array.isArray(root.connections) ? root.connections : []) {
    const conn = record(c, "connection");
    if (typeof conn.conn_id === "string") institutions.set(conn.conn_id, String(conn.org_name ?? conn.name ?? ""));
  }
  const accounts = root.accounts.map((a): SimplefinAccount => {
    const account = record(a, "account");
    const id = text(account.id, "account id");
    const org = typeof account.org === "object" && account.org !== null ? (account.org as { name?: unknown; domain?: unknown }) : undefined;
    const institution =
      (typeof account.conn_id === "string" && institutions.get(account.conn_id)) || String(org?.name ?? org?.domain ?? "") || "Unknown institution";
    const transactions: SimplefinTransaction[] = [];
    for (const t of Array.isArray(account.transactions) ? account.transactions : []) {
      const tx = record(t, "transaction");
      const posted = seconds(tx.posted, "posted time");
      // Not posted yet: the amount and the id can still change, so it waits for a later sync.
      if (tx.pending === true || posted === 0) continue;
      transactions.push({
        externalId: text(tx.id, "transaction id"),
        postedOn: dateOf(posted),
        amountCents: parseCents(text(tx.amount, "transaction amount")),
        description: typeof tx.description === "string" ? tx.description : "",
      });
    }
    return {
      id,
      name: text(account.name, "account name"),
      institution,
      balanceCents: parseCents(text(account.balance, "account balance")),
      balanceOn: dateOf(seconds(account["balance-date"], "balance date")),
      transactions,
    };
  });
  return { accounts, errors };
}

export type Fetch = (url: string, init: { headers: Record<string, string> }) => Promise<{ status: number; json(): Promise<unknown> }>;

/** One GET /accounts for one window. Any failure is reported without the credential. */
export async function fetchWindow(access: SimplefinAccess, window: SyncWindow, fetchFn: Fetch): Promise<SimplefinData> {
  const query = `version=2&start-date=${unixOf(window.from)}&end-date=${unixOf(window.until)}`;
  const where = `${window.from} to ${window.until}`;
  let response: Awaited<ReturnType<Fetch>>;
  try {
    response = await fetchFn(`${access.baseUrl}/accounts?${query}`, { headers: { Authorization: access.authorization } });
  } catch (error) {
    throw new SimplefinError(redact(`SimpleFIN could not be reached for ${where}: ${error instanceof Error ? error.message : String(error)}`, access));
  }
  if (response.status === 402) throw new SimplefinError("SimpleFIN says payment is required. Check the subscription at the Bridge.");
  if (response.status === 403) throw new SimplefinError("SimpleFIN refused the credential. Access may have been revoked; make a new setup token and claim it.");
  if (response.status !== 200) throw new SimplefinError(`SimpleFIN answered ${response.status} for ${where}.`);
  try {
    return parseAccounts(await response.json());
  } catch (error) {
    if (error instanceof SimplefinError) throw new SimplefinError(redact(error.message, access));
    throw new SimplefinError(`SimpleFIN's answer for ${where} could not be read.`);
  }
}

/**
 * Fetches every window and merges them into one list of accounts. All of it is
 * read before anything is returned, so a failure part-way leaves nothing to import.
 */
export async function fetchAll(access: SimplefinAccess, range: SyncWindow, fetchFn: Fetch): Promise<SimplefinData & { requests: number }> {
  const parts = windows(range.from, range.until);
  const byId = new Map<string, SimplefinAccount>();
  const seen = new Map<string, Set<string>>();
  const errors = new Set<string>();
  for (const part of parts) {
    const data = await fetchWindow(access, part, fetchFn);
    for (const e of data.errors) errors.add(e);
    for (const account of data.accounts) {
      const known = byId.get(account.id);
      const ids = seen.get(account.id) ?? new Set<string>();
      seen.set(account.id, ids);
      const fresh = account.transactions.filter((t) => !ids.has(t.externalId));
      for (const t of fresh) ids.add(t.externalId);
      // The newest window's name and balance win; they describe the account today.
      byId.set(account.id, { ...account, transactions: [...(known?.transactions ?? []), ...fresh] });
    }
  }
  return { accounts: [...byId.values()], errors: [...errors], requests: parts.length };
}

/** A first guess at what an account is, from its name. A person checks it before anything is imported. */
export function guessType(name: string): SimplefinAccountType {
  const n = name.toLowerCase();
  if (/mortgage|home loan/.test(n)) return "mortgage";
  if (/loan|lending|auto|student/.test(n)) return "loan";
  if (/card|visa|mastercard|amex|rewards|platinum|cash ?back/.test(n)) return "credit_card";
  if (/401|403|ira|roth|retire|pension|tsp/.test(n)) return "retirement";
  if (/brokerage|invest|securities|stock/.test(n)) return "brokerage";
  if (/saving|money market|reserve|\bcd\b|certificate/.test(n)) return "savings";
  return "checking";
}

export function classOf(type: SimplefinAccountType): "asset" | "liability" {
  return type === "credit_card" || type === "mortgage" || type === "loan" ? "liability" : "asset";
}
