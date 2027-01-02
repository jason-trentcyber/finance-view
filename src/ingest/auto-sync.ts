import { existsSync, readFileSync } from "node:fs";
import { eq, lte } from "drizzle-orm";
import type { Db } from "@/db/client";
import { isMarkedSynthetic } from "@/db/safety";
import { householdMeta } from "@/db/schema";
import { isDemo } from "@/demo/mode";
import { instanceNaming } from "@/naming/hosted";
import { describeReport } from "@/naming/model";
import type { Post } from "@/naming/openrouter";
import type { NamingProvider } from "@/naming/provider";
import { outsideRepository, parseAccessUrl, redact, SimplefinError, type Fetch, type SimplefinAccess } from "./simplefin";
import { checkChoices, NeedsAPerson, SYNCED_THROUGH, syncSimplefin, type AccountChoices } from "./simplefin-sync";

/*
 * The private instance syncs with the banks by itself, once a day (#60), inside the server process: the
 * private database allows one process at a time, so a sync cannot run beside a running app.
 *
 * Only the ordinary sync runs here. One that would ask for the whole year, or that needs an account's type
 * confirmed, is left to a person (`npm run sync`), and the page says so.
 */

/** When the last attempt was made, as an ISO time. An attempt is a sync that got as far as asking the Bridge. */
export const ATTEMPT_KEY = "autosync_attempted_at";
/** What the last attempt, or the last refusal to make one, came to, as JSON. */
export const STATUS_KEY = "autosync_status";
/** The Bridge allows about 24 requests a day. At most one attempt in this long, however often the app starts. */
export const MIN_GAP_MS = 20 * 3_600_000;
/** How often the app looks at whether an attempt is due. The gap above is what limits the attempts. */
export const CHECK_EVERY_MS = 3_600_000;
const REQUEST_TIMEOUT_MS = 30_000;

type Env = Readonly<Record<string, string | undefined>>;

export interface SyncStatus {
  /** When this was written, as an ISO time. */
  at: string;
  kind: "synced" | "failed" | "needs-a-person";
  /** Safe to show: the credential has been struck from it. */
  message: string;
}

export type AutoSyncOutcome = "off" | "demo" | "synthetic" | "too-soon" | "busy" | "synced" | "failed" | "needs-a-person";

/** The two files the sync command reads. With either unset nothing is scheduled. */
export function autoSyncFiles(env: Env): { access: string; accounts: string } | null {
  const access = env.FINANCE_VIEW_SIMPLEFIN_ACCESS_FILE?.trim();
  const accounts = env.FINANCE_VIEW_SIMPLEFIN_ACCOUNTS_FILE?.trim();
  return access && accounts ? { access, accounts } : null;
}

/** Whether this process would sync by itself: not the demo, and both files named. */
export function autoSyncConfigured(env: Env = process.env): boolean {
  return !isDemo(env) && autoSyncFiles(env) !== null;
}

class TooSoon extends Error {}

const g = globalThis as unknown as { __fvAutoSyncRunning?: boolean; __fvAutoSyncTimer?: ReturnType<typeof setInterval> };

async function readMeta(db: Db, key: string): Promise<string | null> {
  const [row] = await db.select().from(householdMeta).where(eq(householdMeta.key, key));
  return row?.value ?? null;
}

async function writeStatus(db: Db, status: SyncStatus): Promise<void> {
  const value = JSON.stringify(status);
  await db.insert(householdMeta).values({ key: STATUS_KEY, value }).onConflictDoUpdate({ target: householdMeta.key, set: { value } });
}

export async function readSyncStatus(db: Db): Promise<SyncStatus | null> {
  const raw = await readMeta(db, STATUS_KEY);
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<SyncStatus>;
    return typeof value.at === "string" && typeof value.message === "string" && (value.kind === "synced" || value.kind === "failed" || value.kind === "needs-a-person") ? (value as SyncStatus) : null;
  } catch {
    return null;
  }
}

export interface AutoSyncOptions {
  db: Db;
  env?: Env;
  cwd?: string;
  now?: () => Date;
  fetch?: Fetch;
  provider?: NamingProvider;
  /** How a request to the hosted model is sent, when the instance has hosted naming on. A test passes a stand-in. */
  post?: Post;
}

/**
 * One look at whether a sync is due, and the sync if it is. Never throws: whatever goes wrong is recorded as
 * the status, with the credential struck out, and the app goes on serving.
 */
export async function runAutoSync(options: AutoSyncOptions): Promise<AutoSyncOutcome> {
  const env = options.env ?? process.env;
  const { db } = options;
  const now = (options.now ?? (() => new Date()))();
  const record = async (kind: SyncStatus["kind"], message: string): Promise<AutoSyncOutcome> => {
    try {
      await writeStatus(db, { at: now.toISOString(), kind, message });
    } catch {
      // The status is a convenience; failing to keep it must not become a second failure.
    }
    return kind;
  };

  // Neither the demo nor the synthetic household may reach the Bridge, and neither may be asked to.
  try {
    if (isDemo(env)) return "demo";
  } catch {
    return "demo";
  }
  const files = autoSyncFiles(env);
  if (!files) return "off";
  if (g.__fvAutoSyncRunning) return "busy";
  g.__fvAutoSyncRunning = true;
  let access: SimplefinAccess | null = null;
  try {
    if (await isMarkedSynthetic(db)) return "synthetic";
    const cwd = options.cwd ?? process.cwd();
    const accessFile = outsideRepository("FINANCE_VIEW_SIMPLEFIN_ACCESS_FILE", env, cwd);
    const accountsFile = outsideRepository("FINANCE_VIEW_SIMPLEFIN_ACCOUNTS_FILE", env, cwd);
    let accessText: string;
    try {
      accessText = readFileSync(accessFile, "utf8");
    } catch {
      throw new SimplefinError("The SimpleFIN access file could not be read.");
    }
    access = parseAccessUrl(accessText);
    let choices: AccountChoices = {};
    if (existsSync(accountsFile)) {
      try {
        choices = checkChoices(JSON.parse(readFileSync(accountsFile, "utf8")));
      } catch (error) {
        if (error instanceof SimplefinError) throw error;
        throw new SimplefinError("The accounts file is not valid JSON.");
      }
    }
    const fetchFn: Fetch = options.fetch ?? ((url, init) => fetch(url, { headers: init.headers, redirect: "error", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }));
    const claimed = async () => {
      // Remembered in the database, so a restart does not make another. Taken just before the first request,
      // and counted from the last attempt whether it worked or not.
      const at = now.toISOString();
      const cutoff = new Date(now.getTime() - MIN_GAP_MS).toISOString();
      const rows = await db
        .insert(householdMeta)
        .values({ key: ATTEMPT_KEY, value: at })
        .onConflictDoUpdate({ target: householdMeta.key, set: { value: at }, setWhere: lte(householdMeta.value, cutoff) })
        .returning({ key: householdMeta.key });
      if (rows.length === 0) throw new TooSoon();
    };

    // The built-in list alone, unless the instance has opted in to hosted naming (ADR-0013). Whatever the model
    // does or fails to do, the sync completes: what it does not name waits for review.
    const naming = options.provider ? null : instanceNaming(env, cwd, options.post);
    const result = await syncSimplefin(db, {
      access,
      choices,
      fetch: fetchFn,
      provider: options.provider ?? naming!.provider,
      today: now.toISOString().slice(0, 10),
      ordinaryOnly: true,
      beforeRequest: claimed,
    });
    // Counts and fixed words only, to the log. The key is in neither, and nothing is added to what a page shows.
    if (naming?.hosted && naming.hosted.report().requests > 0) console.log(`auto-sync: ${describeReport(naming.hosted.report())}`);
    if (result.status === "needs-account-types") {
      return await record("needs-a-person", `${Object.keys(result.missing).length} account(s) the Bridge returned are not in the accounts file yet. A person has to run npm run sync to set their types.`);
    }
    if (result.errors.length > 0) {
      return await record("failed", redact(`The Bridge reported ${result.errors.length} problem(s): ${result.errors.join("; ")}. The next attempt asks for the same days again.`, access));
    }
    return await record("synced", `Synced ${result.from} to ${result.until}: ${result.inserted} new transaction(s).`);
  } catch (error) {
    if (error instanceof TooSoon) return "too-soon";
    if (error instanceof NeedsAPerson) return await record("needs-a-person", access ? redact(error.message, access) : error.message);
    if (error instanceof SimplefinError) return await record("failed", access ? redact(error.message, access) : error.message);
    // Anything else is named by its type only: its message is not known to be free of the credential or of real data.
    return await record("failed", `Unexpected error (${error instanceof Error ? error.name : "unknown"}).`);
  } finally {
    g.__fvAutoSyncRunning = false;
  }
}

/** Starts the daily check for this process, once. A tick that fails is logged by its type and the next one runs as usual. */
export function startAutoSync(db: Db, options: Omit<AutoSyncOptions, "db"> = {}): void {
  const env = options.env ?? process.env;
  if (g.__fvAutoSyncTimer || !autoSyncConfigured(env)) return;
  // Hosted naming asked for and unusable is said once, as a members file that cannot be read is. It never holds the key.
  const naming = instanceNaming(env, options.cwd ?? process.cwd(), options.post);
  if (naming.problem) console.error(`Hosted naming is on and is not used: ${naming.problem}`);
  const tick = () => {
    runAutoSync({ ...options, db })
      .then((outcome) => {
        if (outcome === "synced" || outcome === "failed" || outcome === "needs-a-person") console.log(`auto-sync: ${outcome}`);
      })
      .catch((error) => console.error(`auto-sync: ${error instanceof Error ? error.name : "error"}`));
  };
  tick();
  g.__fvAutoSyncTimer = setInterval(tick, CHECK_EVERY_MS);
  g.__fvAutoSyncTimer.unref();
}

/** What a page says about the banks, or null when the app does not sync by itself. */
export async function loadSyncSummary(db: Db, env: Env = process.env): Promise<string | null> {
  if (!autoSyncConfigured(env) || (await isMarkedSynthetic(db))) return null;
  return describeSync(await readMeta(db, SYNCED_THROUGH), await readSyncStatus(db));
}

export function describeSync(syncedThrough: string | null, status: SyncStatus | null): string {
  const synced = syncedThrough ? `Banks last synced ${syncedThrough}.` : "Banks not synced yet.";
  if (!status || status.kind === "synced") return synced;
  const when = status.at.slice(0, 10);
  return status.kind === "failed" ? `${synced} The attempt on ${when} failed: ${status.message}` : `${synced} ${status.message} (${when})`;
}
