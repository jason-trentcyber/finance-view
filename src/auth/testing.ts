import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runUserSet } from "./cli";
import type { Role, ScryptParams } from "./members";

/** The cheapest hash the members file accepts, so tests do not spend a second per password. */
export const FAST: ScryptParams = { N: 16384, r: 8, p: 1 };

export const REPOSITORY = path.resolve(__dirname, "../..");

/** A folder outside the repository, as the members file has to be. */
export function outsideFolder(): { dir: string; file: string; remove: () => void } {
  const dir = mkdtempSync(path.join(tmpdir(), "fv-members-"));
  return { dir, file: path.join(dir, "members.json"), remove: () => rmSync(dir, { recursive: true, force: true }) };
}

/**
 * Runs the real user:set command with the password typed at an injected prompt.
 * "no role" leaves --role out, as when changing a password. Returns everything the command said and asked.
 */
export async function addMember(file: string, username: string, password: string, role: Role | "no role" = "editor"): Promise<string[]> {
  const output: string[] = [];
  await runUserSet(role === "no role" ? [username] : [username, "--role", role], {
    env: { FINANCE_VIEW_USERS_FILE: file },
    cwd: REPOSITORY,
    askHidden: async (question) => {
      output.push(question);
      return password;
    },
    say: (line) => output.push(line),
    scrypt: FAST,
  });
  return output;
}
