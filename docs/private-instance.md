# Running a private instance

How to set up and look after the household's own instance: the one that holds real bank data, as opposed to the public demo (`docs/deploy.md`). ADR-0002 left "how the private instance is run and backed up on its machine" open; this page records the practice. It decides nothing new.

Every path and name below is an example. Put your own in their place, and keep them on the machine (see the last section).

## Where things live

| What | Example path | Why there |
|---|---|---|
| The instance's checkout | `/srv/finance-view/app` | Its own checkout, not the one you develop in, so a half-finished branch never runs against real data. A git worktree on its own branch works. |
| The settings file | `/srv/finance-view/instance.env` | One file that both the app and the commands read, so they always open the same database. |
| The database | `/srv/finance-view/db` | The built-in database (PGlite) keeps its files in this folder. |
| The SimpleFIN setup token | `/srv/finance-view/simplefin-setup-token` | Used once, then deleted. |
| The SimpleFIN access file | `/srv/finance-view/simplefin-access` | A credential. Readable by its owner only. |
| The accounts file | `/srv/finance-view/simplefin-accounts.json` | What each account is (checking, card, ...), checked by a person. |
| Statement files | `/srv/finance-view/statements` | Downloaded from the banks, for rebuilding history. |
| Backups | `/srv/finance-view/backups` | Copies of the above. |

The database, the SimpleFIN files and the statements folder live outside any checkout. `npm run sync`, `npm run simplefin:claim` and `npm run import:statements` refuse a path inside the checkout they are run from.

Make the checkout, as a worktree of your development checkout on a branch called `instance`:

```bash
git -C /path/to/your/development/checkout fetch origin
git -C /path/to/your/development/checkout worktree add -b instance /srv/finance-view/app origin/main
```

Write `/srv/finance-view/instance.env`:

```bash
export PGLITE_DIR=/srv/finance-view/db
export FV_SEED_SYNTHETIC=false
export FINANCE_VIEW_SIMPLEFIN_SETUP_TOKEN_FILE=/srv/finance-view/simplefin-setup-token
export FINANCE_VIEW_SIMPLEFIN_ACCESS_FILE=/srv/finance-view/simplefin-access
export FINANCE_VIEW_SIMPLEFIN_ACCOUNTS_FILE=/srv/finance-view/simplefin-accounts.json
```

`FV_SEED_SYNTHETIC=false` matters: without it, the app fills an empty database with the synthetic household, and the sync and the statements command then refuse that database. Leave `DATABASE_URL`, `FV_DEMO` and `FV_TODAY` unset: the statements command works only on PGlite, demo mode never writes to the database, and a real instance uses the real date. Every setting is described in `env.example`.

Every command on this page is run from the instance's checkout, in a shell that has read the settings file:

```bash
cd /srv/finance-view/app
. /srv/finance-view/instance.env
```

## A production build, not the development server

```bash
npm ci
npm run build
```

Then start it with `npm start`, once there is a database (after the first connection, below). It serves the app on port 3000 and stays in the foreground. Stop it with Ctrl+C. Next.js prints a warning that `next start` does not work with `output: standalone`. It does work here: the standalone server is what the demo's container image runs, and the browser tests in CI start the app with `next start` too. Do not use `npm run dev` for the instance: a development server opened from another machine does not finish loading its scripts, so no button works.

The app has no login of its own yet. Until the identity gate and the logins exist, keep port 3000 reachable from this machine or the home network only.

## One process at a time

The built-in database allows one process to open it. Stop the app before `npm run sync` or `npm run import:statements`, and start it again after. Running either while the app is up is not supported.

This is a manual step for now. #60 will make the daily sync run by itself, and remove this step for the sync.

## First connection

1. At SimpleFIN Bridge, connect the banks and make a setup token. Save the token into the setup token file.
2. Claim it. This writes the access file and spends the token:

   ```bash
   npm run simplefin:claim
   rm /srv/finance-view/simplefin-setup-token
   ```

3. Sync once. The first run imports nothing: it writes a first guess at each account's type into the accounts file and stops.

   ```bash
   npm run sync
   ```

4. Open the accounts file and check every `"type"`: one of `checking`, `savings`, `credit_card`, `brokerage`, `retirement`, `mortgage`, `loan`, or `skip` to leave an account out. The type decides whether a balance is owned or owed, so a wrong guess puts a card's debt into net worth as money. Then sync again, which imports up to a year:

   ```bash
   npm run sync
   ```

5. Start the app:

   ```bash
   npm start
   ```

The first sync fills the database. `npm start` on a database that is still empty stops with "The database is empty and synthetic seeding is not enabled", which is the guard doing its job.

Later syncs are the same: stop the app, `npm run sync`, `npm start`. A sync that finds a new account stops again for its type. `npm run sync -- --year` asks for the whole year again; what is already there is skipped.

## Updating

Stop, fetch, build, start, in that order. Stop the app with Ctrl+C, take a backup (below), then:

```bash
cd /srv/finance-view/app
. /srv/finance-view/instance.env
git fetch origin
git merge --ff-only origin/main
npm ci
npm run build
npm start
```

`npm start` applies any new database migrations before the app opens. If `git merge --ff-only` refuses, the `instance` branch has a commit of its own; nothing should be committed there.

## History from statement files

The sync reaches about a year back. A bank's own statement files reach further. The statements command builds a new database whose history comes from the files, with the sync supplying the days after them. The old database is only read.

### Download

- Accounts: checking, savings and credit cards. Investment and loan accounts are carried over from the sync as they are.
- Format: OFX, QFX or QBO. Banks label these "Quicken", "QuickBooks" or "Money" downloads. A CSV or PDF is not read.
- Range: as far back as the bank offers, up to the day you download. The files have to overlap the synced history for the command to recognise which account a file is.
- One account per file. Put every file in `/srv/finance-view/statements` and nothing else.

### Check

Stop the app first. Then:

```bash
npm run import:statements -- /srv/finance-view/statements
```

This writes nothing. It prints a table:

- Under `Files:`, each file with its transaction count, its dates and the last four characters of its account number, and on the next line the account it goes to, or `NO ACCOUNT FOUND`.
- `NOT READ` lines: a file that is not OFX, QFX or QBO, or that could not be read, with the reason. Fix it or move it out of the folder.
- Under `Accounts rebuilt from files:`, each account with how many transactions come from files and from which day the sync takes over.
- A `CHECK:` line: synced transactions on or before that day that are in no file, and would be left out. Usually a file is missing a stretch of dates; download it and check again. If no file from the bank has them, decide whether to rebuild without them: `--go` does not stop for this line.
- A `note:` line: transactions in a file after that day that are not synced yet. Nothing to do; the next sync brings them.
- `Accounts with no file, carried over as they are:` and a `TOTAL:` line.

The command ends with exit status 3 while any file is unplaced or unread.

### Place a file the command could not match

A file that shares too few transactions with any account shows `NO ACCOUNT FOUND`, and the command lists every account with its id. Say which account the file is for, and check again:

```bash
npm run import:statements -- /srv/finance-view/statements --map checking-2025.qfx=simplefin:ACT-123
```

Give one `--map file=id` per unplaced file, using the file name and an id from that list.

### Rebuild

When the check shows every file placed and no `NOT READ`, repeat the same command with `--into`, a folder that does not exist yet, and `--go`:

```bash
npm run import:statements -- /srv/finance-view/statements --into /srv/finance-view/db-rebuilt --go
```

Keep any `--map` options. It ends with a `REBUILT:` line. If it stops part-way, delete the `--into` folder before trying again.

### Start on the new database

Point `PGLITE_DIR` in the settings file at the new folder, read the file again, and start:

```bash
sed -i 's|^export PGLITE_DIR=.*|export PGLITE_DIR=/srv/finance-view/db-rebuilt|' /srv/finance-view/instance.env
. /srv/finance-view/instance.env
npm start
```

The change goes in the settings file, not only in the shell, so the next `npm run sync` writes to the same database the app reads. Keep the old database folder as it is. If something in the rebuilt history looks wrong, stop the app, run the same `sed` with `/srv/finance-view/db` in place of `/srv/finance-view/db-rebuilt`, read the file again, and start. Delete the old folder only once you trust the new one.

Check that it answers:

```bash
curl -s http://localhost:3000/api/health
```

It returns `"status":"ok"`.

### What a rebuild does not carry over

- Names and categories given to single transactions by hand. The records they were attached to are replaced by the files' records.
- Transfer corrections: a pair you linked or unlinked by hand. Transfers are paired again automatically.

Rules, accounts and their types, balances, holdings, the dashboard layout and recurring-charge decisions are carried. So before rebuilding, turn the corrections you care about into rules rather than single edits. A rule names every matching transaction in the rebuilt history.

## Backing up

With the app stopped, copy:

- the database folder (`/srv/finance-view/db`, or whichever folder `PGLITE_DIR` names, and the previous one while you keep it),
- the settings file,
- the SimpleFIN access file and the accounts file,
- the statements folder, if you want to rebuild again later.

This copies everything under `/srv/finance-view` except the checkout and the backups themselves:

```bash
mkdir -p /srv/finance-view/backups
tar -czf /srv/finance-view/backups/finance-view-$(date +%F).tar.gz -C /srv --exclude=finance-view/app --exclude=finance-view/backups finance-view
```

A copy taken while the app runs may be half-written. A copy on the same disk does not survive that disk: copy the file to another drive as well. The backup holds a bank credential and the household's whole history: keep it on storage only the household can read. The checkout is not backed up; it is the repository and can be made again.

To restore, stop the app and move the current database folder aside, so none of its files mix with the copy's. Then unpack the copy and start:

```bash
mv /srv/finance-view/db /srv/finance-view/db-before-restore
tar -xzf /srv/finance-view/backups/finance-view-2026-01-31.tar.gz -C /srv
. /srv/finance-view/instance.env
npm start
```

Use the folder `PGLITE_DIR` names, if it is not `db`, and the date of the copy you want. The settings file is read again because the copy's may name a different database folder.

## What never leaves the machine

No real figure, transaction description, account name, institution, account number or path from the instance goes into an issue, a pull request or a chat with an agent. When reporting a problem, give counts and dates, and only where they are needed: "the check showed 2 NOT READ files and a CHECK line of 14" is enough. The commands are written to print counts, dates and file names for the same reason; the file names are yours, so name files plainly.
