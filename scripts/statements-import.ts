/**
 * Rebuilds the household's history from statement files downloaded from the banks (OFX, QFX or QBO),
 * with the sync supplying the days after them (ADR-0003, file import; see src/ingest/statements.ts).
 *
 *   npm run import:statements -- /path/to/folder                           says what would happen; writes nothing
 *   npm run import:statements -- /path/to/folder --map file.ofx=<id>       says which account a file is for
 *   npm run import:statements -- /path/to/folder --into /path/to/new-db --go
 *
 * Needs PGLITE_DIR, the private instance's database. It is only read. `--go` fills a new database in
 * `--into`, which must not exist yet; the app is then started on the new one, and the old one is left
 * as it was. The folder and both databases are kept outside the repository.
 *
 * Prints file names, each account's institution, name and type, counts and dates, on this terminal,
 * so a person can check which file went where. Nothing from a transaction is printed.
 */
import { importStatements } from "../src/commands/import-statements";

process.exitCode = await importStatements({
  args: process.argv.slice(2),
  env: process.env,
  cwd: process.cwd(),
  out: (line) => console.log(line),
  err: (line) => console.error(line),
});
