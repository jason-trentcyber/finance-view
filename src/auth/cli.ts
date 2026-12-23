import { MIN_PASSWORD_LENGTH } from "./config";
import { DEFAULT_SCRYPT, findMember, isValidUsername, membersFilePath, MembersError, newMembersFile, readMembersFile, removeMember, ROLES, setMember, writeMembersFile, type Role, type ScryptParams } from "./members";

/*
 * The two commands that write the members file (ADR-0012):
 *
 *   npm run user:set -- <username> --role editor|viewer
 *   npm run user:remove -- <username>
 *
 * A password is only ever typed at a prompt that does not echo. It is not an
 * argument, is not read from the environment and is never printed.
 */

export interface CliIo {
  env: Readonly<Record<string, string | undefined>>;
  cwd: string;
  /** Asks a question and returns what was typed, without showing it. */
  askHidden: (question: string) => Promise<string>;
  say: (line: string) => void;
  /** The cost of the hash; the default outside tests. */
  scrypt?: ScryptParams;
}

const SET_USAGE = "Usage: npm run user:set -- <username> --role editor|viewer";
const REMOVE_USAGE = "Usage: npm run user:remove -- <username>";

function parseSet(argv: readonly string[]): { username: string; role?: Role } {
  let username: string | undefined;
  let role: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--role" && role === undefined && i + 1 < argv.length) role = argv[++i];
    else if (arg.startsWith("--role=") && role === undefined) role = arg.slice("--role=".length);
    else if (!arg.startsWith("-") && username === undefined) username = arg;
    // Said without repeating the argument: it may be a password someone tried to pass.
    else throw new MembersError(`An argument was not understood. The password is typed at the prompt, never given as an argument. ${SET_USAGE}`);
  }
  if (!username) throw new MembersError(SET_USAGE);
  if (role !== undefined && !(ROLES as readonly string[]).includes(role)) throw new MembersError(`The role is editor or viewer. ${SET_USAGE}`);
  return { username, role: role as Role | undefined };
}

function checkUsername(username: string) {
  if (!isValidUsername(username)) throw new MembersError("A username is 1 to 32 letters, digits, dots, dashes or underscores, starting with a letter or a digit.");
}

/** Adds a member or changes a member's password. Either way, sessions issued for that member before are ended. */
export async function runUserSet(argv: readonly string[], io: CliIo): Promise<void> {
  const { username, role } = parseSet(argv);
  checkUsername(username);
  const file = membersFilePath(io.env, io.cwd);
  const before = readMembersFile(file);
  const known = before ? findMember(before, username) : undefined;
  if (!known && !role) throw new MembersError(`${username} is a new member, so say what they are: --role editor or --role viewer.`);

  const password = await io.askHidden(`Password for ${known?.username ?? username} (at least ${MIN_PASSWORD_LENGTH} characters, not shown): `);
  if ([...password].length < MIN_PASSWORD_LENGTH) throw new MembersError(`The password must be at least ${MIN_PASSWORD_LENGTH} characters. Nothing was changed.`);
  const again = await io.askHidden("The same password again: ");
  if (again !== password) throw new MembersError("The two passwords are not the same. Nothing was changed.");

  // Read again after the prompts, which can take a while: another change made meanwhile is kept.
  const current = readMembersFile(file) ?? newMembersFile();
  const existing = findMember(current, username);
  const finalRole = role ?? existing?.role;
  if (!finalRole) throw new MembersError(`${username} is a new member, so say what they are: --role editor or --role viewer.`);
  writeMembersFile(file, await setMember(current, { username, role: finalRole, password }, io.scrypt ?? DEFAULT_SCRYPT));
  io.say(existing ? `set: ${existing.username} has a new password and is ${finalRole}. Sessions from before this are ended.` : `set: ${username} can sign in, as ${finalRole}.`);
}

/** Removes a member. Their sessions end at their next request. */
export async function runUserRemove(argv: readonly string[], io: Omit<CliIo, "askHidden" | "scrypt">): Promise<void> {
  if (argv.length !== 1 || argv[0]!.startsWith("-")) throw new MembersError(REMOVE_USAGE);
  const username = argv[0]!;
  checkUsername(username);
  const file = membersFilePath(io.env, io.cwd);
  const current = readMembersFile(file);
  const existing = current ? findMember(current, username) : undefined;
  if (!current || !existing) throw new MembersError(`There is no member called ${username}. Nothing was changed.`);
  writeMembersFile(file, removeMember(current, username));
  io.say(`removed: ${existing.username} can no longer sign in, and their sessions are ended.`);
}

/**
 * Reads one line from the terminal without echoing it. Refuses when there is no
 * terminal, so a password is never piped in from a file or another command's output.
 */
export function askHiddenOnTerminal(question: string): Promise<string> {
  const input = process.stdin;
  if (!input.isTTY || !process.stderr.isTTY) return Promise.reject(new MembersError("The password is typed at a prompt, so this command needs a terminal."));
  return new Promise((resolve, reject) => {
    let typed = "";
    process.stderr.write(question);
    input.setRawMode(true);
    input.resume();
    input.setEncoding("utf8");
    const finish = (done: () => void) => {
      input.off("data", onData);
      input.setRawMode(false);
      input.pause();
      process.stderr.write("\n");
      done();
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n" || ch === "\u0004") return finish(() => resolve(typed));
        if (ch === "\u0003") return finish(() => reject(new MembersError("Stopped. Nothing was changed.")));
        if (ch === "\u007f" || ch === "\b") typed = [...typed].slice(0, -1).join("");
        else if (ch >= " ") typed += ch;
      }
    };
    input.on("data", onData);
  });
}

/** Runs a command and turns its outcome into an exit status: 0 done, 2 refused with a reason, 1 failed. */
export async function main(run: () => Promise<void>): Promise<never> {
  try {
    await run();
    process.exit(0);
  } catch (error) {
    if (error instanceof MembersError) {
      console.error(`refused: ${error.message}`);
      process.exit(2);
    }
    console.error(`failed: ${error instanceof Error ? error.name : "unknown error"}`);
    process.exit(1);
  }
}
