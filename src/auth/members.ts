import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, lstatSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

/*
 * The household's members (ADR-0012): one file outside the repository, readable
 * by its owner only. For each member a username, a role and a salted scrypt
 * hash, never a password. The file also holds the secret that signs sessions.
 * The commands (npm run user:set, user:remove) write it; the app reads it on
 * every request, so a change takes effect without a restart.
 */

export class MembersError extends Error {}

export const MEMBERS_FILE_SETTING = "FINANCE_VIEW_USERS_FILE";
export const ROLES = ["editor", "viewer"] as const;
export type Role = (typeof ROLES)[number];

/** scrypt cost. N=2^15, r=8, p=3 is one of OWASP's recommended settings; it needs about 32 MiB per hash. */
export interface ScryptParams {
  N: number;
  r: number;
  p: number;
}
export const DEFAULT_SCRYPT: ScryptParams = { N: 32768, r: 8, p: 3 };
const KEY_BYTES = 32;
const SALT_BYTES = 16;
const SECRET_BYTES = 32;

const b64 = z.string().regex(/^[A-Za-z0-9_-]+$/);
const memberSchema = z.strictObject({
  username: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/),
  role: z.enum(ROLES),
  /** Changes whenever the entry is written. A session names the version it was issued for. */
  version: b64.min(16),
  salt: b64.min(22),
  hash: b64.length(43),
  scrypt: z.strictObject({
    N: z.number().int().min(16384).max(1048576).refine((n) => (n & (n - 1)) === 0),
    r: z.number().int().min(8).max(32),
    p: z.number().int().min(1).max(16),
  }),
});
const fileSchema = z.strictObject({
  format: z.literal(1),
  secret: b64.length(43),
  members: z.array(memberSchema).max(50),
});

export type Member = z.infer<typeof memberSchema>;
export type MembersFile = z.infer<typeof fileSchema>;

type Env = Readonly<Record<string, string | undefined>>;

/** The key a username is compared by: usernames differ only by case are the same member. */
export function usernameKey(username: string): string {
  return username.trim().toLowerCase();
}

export function isValidUsername(username: string): boolean {
  return memberSchema.shape.username.safeParse(username).success;
}

export function findMember(file: MembersFile, username: string): Member | undefined {
  const key = usernameKey(username);
  return file.members.find((m) => usernameKey(m.username) === key);
}

/** The checkout a process runs in: the nearest folder at or above `cwd` that holds `.git`, or `cwd` itself. */
export function repositoryRoot(cwd: string): string {
  let dir = path.resolve(cwd);
  for (;;) {
    if (existsSync(path.join(dir, ".git"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return path.resolve(cwd);
    dir = parent;
  }
}

/** A path with its symbolic links followed as far as it exists, so a link cannot hide where a file really is. */
export function realPath(p: string): string {
  let dir = path.resolve(p);
  const rest: string[] = [];
  for (;;) {
    try {
      return path.join(realpathSync(dir), ...rest);
    } catch {
      const parent = path.dirname(dir);
      if (parent === dir) return path.resolve(p);
      rest.unshift(path.basename(dir));
      dir = parent;
    }
  }
}

/**
 * The members file named by FINANCE_VIEW_USERS_FILE. It must be set and must not
 * be inside the repository: the repository is public and holds synthetic data only.
 */
export function membersFilePath(env: Env = process.env, cwd: string = process.cwd()): string {
  const value = env[MEMBERS_FILE_SETTING];
  if (!value) throw new MembersError(`${MEMBERS_FILE_SETTING} is not set.`);
  if (!path.isAbsolute(value)) throw new MembersError(`${MEMBERS_FILE_SETTING} must be an absolute path.`);
  const resolved = path.resolve(/*turbopackIgnore: true*/ value);
  const root = realPath(repositoryRoot(cwd));
  for (const candidate of [resolved, realPath(resolved)]) {
    const relative = path.relative(root, candidate);
    // Outside only when the way there starts by going up a folder. A name that merely begins with two dots (`..members.json`) is inside.
    const outside = relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
    if (!outside) {
      throw new MembersError(`${MEMBERS_FILE_SETTING} points inside the repository. The members file is kept outside it.`);
    }
  }
  return resolved;
}

/**
 * Reads the members file, or says why it cannot be used. A file that others on
 * the machine can read is refused: it holds the secret that signs sessions.
 * Returns undefined when there is no file yet.
 */
export function readMembersFile(file: string): MembersFile | undefined {
  let stat;
  try {
    stat = lstatSync(/*turbopackIgnore: true*/ file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new MembersError("The members file cannot be read.");
  }
  if (!stat.isFile()) throw new MembersError("The members file is not a regular file.");
  if (process.platform !== "win32" && (stat.mode & 0o077) !== 0) {
    throw new MembersError("The members file can be read by others on this machine. It must be readable by its owner only (chmod 600).");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(/*turbopackIgnore: true*/ file, "utf8"));
  } catch {
    throw new MembersError("The members file cannot be read as a members file.");
  }
  const result = fileSchema.safeParse(parsed);
  if (!result.success) throw new MembersError("The members file cannot be read as a members file.");
  const keys = result.data.members.map((m) => usernameKey(m.username));
  if (new Set(keys).size !== keys.length) throw new MembersError("The members file names the same member twice.");
  return result.data;
}

/** What the app asks on every request: the members, or nothing when login cannot work. Never throws. */
export function loadMembers(env: Env = process.env, cwd: string = process.cwd()): { file: MembersFile } | { file: undefined; reason: string } {
  try {
    const file = readMembersFile(membersFilePath(env, cwd));
    return file ? { file } : { file: undefined, reason: "The members file does not exist yet. Add a member with npm run user:set." };
  } catch (error) {
    return { file: undefined, reason: error instanceof MembersError ? error.message : "The members file cannot be read." };
  }
}

/** Writes the whole file at once, readable by its owner only: a reader sees the old file or the new one, never half. */
export function writeMembersFile(file: string, contents: MembersFile) {
  const checked = fileSchema.parse(contents);
  const temporary = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(/*turbopackIgnore: true*/ temporary, `${JSON.stringify(checked, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    chmodSync(/*turbopackIgnore: true*/ temporary, 0o600);
    renameSync(/*turbopackIgnore: true*/ temporary, file);
  } catch (error) {
    rmSync(/*turbopackIgnore: true*/ temporary, { force: true });
    if (error instanceof MembersError) throw error;
    throw new MembersError(`The members file could not be written (${(error as NodeJS.ErrnoException).code ?? "unknown error"}).`);
  }
}

export function newMembersFile(): MembersFile {
  return { format: 1, secret: randomBytes(SECRET_BYTES).toString("base64url"), members: [] };
}

const newVersion = () => randomBytes(12).toString("base64url");

export function derive(password: string, salt: Buffer, params: ScryptParams): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // Node refuses a cost above 32 MiB unless told otherwise; this allows what the parameters need and a little more.
    const maxmem = 128 * params.N * params.r * 2;
    scrypt(password.normalize("NFKC"), salt, KEY_BYTES, { N: params.N, r: params.r, p: params.p, maxmem }, (error, key) => (error ? reject(error) : resolve(key)));
  });
}

/** Adds a member, or replaces a member's password and role. Their entry gets a new version, which ends their sessions. */
export async function setMember(file: MembersFile, input: { username: string; role: Role; password: string }, params: ScryptParams = DEFAULT_SCRYPT): Promise<MembersFile> {
  const salt = randomBytes(SALT_BYTES);
  const hash = await derive(input.password, salt, params);
  const existing = findMember(file, input.username);
  const entry: Member = {
    username: existing?.username ?? input.username,
    role: input.role,
    version: newVersion(),
    salt: salt.toString("base64url"),
    hash: hash.toString("base64url"),
    scrypt: { ...params },
  };
  return { ...file, members: [...file.members.filter((m) => m !== existing), entry] };
}

export function removeMember(file: MembersFile, username: string): MembersFile {
  const existing = findMember(file, username);
  return { ...file, members: file.members.filter((m) => m !== existing) };
}

/** Gives a member's entry a new version, which ends every session issued for the old one. */
export function endSessions(file: MembersFile, username: string): MembersFile {
  const existing = findMember(file, username);
  return { ...file, members: file.members.map((m) => (m === existing ? { ...m, version: newVersion() } : m)) };
}

// What a password is checked against when the username is no member's, so an unknown name costs the same as a known one.
const NOBODY_SALT = randomBytes(SALT_BYTES);
const NOBODY_HASH = randomBytes(KEY_BYTES);

/**
 * Whether this is the member's password. A hash is computed whether or not there
 * is such a member, and the comparison takes the same time whatever it finds.
 */
export async function passwordMatches(member: Member | undefined, password: string, fallback: ScryptParams = DEFAULT_SCRYPT): Promise<boolean> {
  const salt = member ? Buffer.from(member.salt, "base64url") : NOBODY_SALT;
  const expected = member ? Buffer.from(member.hash, "base64url") : NOBODY_HASH;
  const derived = await derive(password, salt, member?.scrypt ?? fallback);
  const same = derived.length === expected.length && timingSafeEqual(derived, expected);
  return same && member !== undefined;
}
