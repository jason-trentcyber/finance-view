/**
 * Removes a household member from the private instance's login (ADR-0012). Their sessions end at their next request.
 *
 *   npm run user:remove -- <username>
 *
 * Needs FINANCE_VIEW_USERS_FILE, a path outside the repository.
 */
import { main, runUserRemove } from "../src/auth/cli";

void main(() => runUserRemove(process.argv.slice(2), { env: process.env, cwd: process.cwd(), say: (line) => console.log(line) }));
