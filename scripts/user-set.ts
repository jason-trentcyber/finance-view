/**
 * Adds a household member to the private instance's login, or changes a member's password (ADR-0012).
 *
 *   npm run user:set -- <username> --role editor|viewer
 *
 * Needs FINANCE_VIEW_USERS_FILE, a path outside the repository. The file is created on first use,
 * readable by its owner only. The password is typed twice at a prompt that does not show it; it is
 * never an argument, never read from the environment and never printed.
 */
import { askHiddenOnTerminal, main, runUserSet } from "../src/auth/cli";

void main(() => runUserSet(process.argv.slice(2), { env: process.env, cwd: process.cwd(), askHidden: askHiddenOnTerminal, say: (line) => console.log(line) }));
