import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import { realPath, repositoryRoot } from "@/auth/members";
import { isDemo } from "@/demo/mode";
import { ModelNamingProvider } from "./model";
import { OpenRouterClient, type Post } from "./openrouter";
import { InOrderProvider, MerchantListProvider, type NamingProvider } from "./provider";

/*
 * Hosted naming is opt-in (ADR-0003 clause 8, ADR-0013). It is off unless a
 * private instance sets FINANCE_VIEW_HOSTED_NAMING=on and names a key file
 * outside the checkout that only its owner can read. The demo reads neither
 * setting. Whatever is wrong with the settings, the answer is the same as off:
 * the merchant list alone, nothing sent, and a reason that can be shown.
 */

export const HOSTED_NAMING_SETTING = "FINANCE_VIEW_HOSTED_NAMING";
export const KEY_FILE_SETTING = "FINANCE_VIEW_OPENROUTER_KEY_FILE";

/** Why hosted naming cannot be used. Its message is safe to show: it never holds the key. */
export class HostedNamingError extends Error {}

type Env = Readonly<Record<string, string | undefined>>;

/** Whether the instance has asked for hosted naming. Never in the demo. Unset and off both mean no; a value other than on or off is an error. */
export function hostedNamingAsked(env: Env = process.env): boolean {
  let demo: boolean;
  try {
    demo = isDemo(env);
  } catch {
    demo = true;
  }
  if (demo) return false;
  const value = env[HOSTED_NAMING_SETTING]?.trim();
  if (!value || value === "off") return false;
  if (value === "on") return true;
  throw new HostedNamingError(`${HOSTED_NAMING_SETTING} must be on or off. Hosted naming stays off.`);
}

/** The key file named by FINANCE_VIEW_OPENROUTER_KEY_FILE: set, absolute, and outside the checkout, as the members file is. */
export function keyFilePath(env: Env = process.env, cwd: string = process.cwd()): string {
  const value = env[KEY_FILE_SETTING];
  if (!value) throw new HostedNamingError(`${KEY_FILE_SETTING} is not set.`);
  if (!path.isAbsolute(value)) throw new HostedNamingError(`${KEY_FILE_SETTING} must be an absolute path.`);
  const resolved = path.resolve(/*turbopackIgnore: true*/ value);
  const root = realPath(repositoryRoot(cwd));
  for (const candidate of [resolved, realPath(resolved)]) {
    const relative = path.relative(root, candidate);
    const outside = relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
    if (!outside) throw new HostedNamingError(`${KEY_FILE_SETTING} points inside the repository. The key file is kept outside it.`);
  }
  return resolved;
}

/** The key, or why the file cannot be used. A file others on the machine can read is refused. */
export function readKeyFile(file: string): string {
  let stat;
  try {
    stat = lstatSync(/*turbopackIgnore: true*/ file);
  } catch {
    throw new HostedNamingError("The key file cannot be read.");
  }
  if (!stat.isFile()) throw new HostedNamingError("The key file is not a regular file.");
  if (process.platform !== "win32" && (stat.mode & 0o077) !== 0) {
    throw new HostedNamingError("The key file can be read by others on this machine. It must be readable by its owner only (chmod 600).");
  }
  let key: string;
  try {
    key = readFileSync(/*turbopackIgnore: true*/ file, "utf8").trim();
  } catch {
    throw new HostedNamingError("The key file cannot be read.");
  }
  // One word of printable characters: nothing that could start another header.
  if (!/^[\x21-\x7e]{8,512}$/.test(key)) throw new HostedNamingError("The key file does not hold a key.");
  return key;
}

export interface InstanceNaming {
  /** What names a transaction no rule names. */
  provider: NamingProvider;
  /** The model's part, when hosted naming is on and usable: for its counts afterwards. */
  hosted: ModelNamingProvider | null;
  /** Why hosted naming was asked for and is not used, or null. */
  problem: string | null;
}

/**
 * The provider an instance names with. Off, in the demo, or unusable: the
 * built-in merchant list alone. On: the merchant list first, then the hosted
 * model for what the list is not sure of. Never throws.
 */
export function instanceNaming(env: Env = process.env, cwd: string = process.cwd(), send?: Post): InstanceNaming {
  const list = new MerchantListProvider();
  try {
    if (!hostedNamingAsked(env)) return { provider: list, hosted: null, problem: null };
    const hosted = new ModelNamingProvider(new OpenRouterClient(readKeyFile(keyFilePath(env, cwd)), send));
    return { provider: new InOrderProvider([list, hosted]), hosted, problem: null };
  } catch (error) {
    return { provider: list, hosted: null, problem: error instanceof HostedNamingError ? error.message : "The hosted naming settings cannot be read." };
  }
}
