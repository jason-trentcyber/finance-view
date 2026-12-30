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
| The members file | `/srv/finance-view/members.json` | Who may sign in: usernames, roles, password hashes and the secret that signs sessions. Readable by its owner only. |
| The OpenRouter key file | `/srv/finance-view/openrouter-key` | Only if hosted naming is switched on (below). A credential. Readable by its owner only. |
| Statement files | `/srv/finance-view/statements` | Downloaded from the banks, for rebuilding history. |
| Backups | `/srv/finance-view/backups` | Copies of the above. |

The database, the SimpleFIN files and the statements folder live outside any checkout. `npm run sync`, `npm run simplefin:claim` and `npm run import:statements` refuse a path inside the checkout they are run from. The same goes for the members file: the app, `npm run user:set` and `npm run user:remove` refuse one inside the checkout.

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
export FINANCE_VIEW_LOGIN=required
export FINANCE_VIEW_USERS_FILE=/srv/finance-view/members.json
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

With `FINANCE_VIEW_LOGIN=required` in the settings file, the app asks every person for a username and a password before it shows anything (next section). Without that line it asks nobody, and anyone who can reach port 3000 sees everything: keep the line.

## Who may sign in

The login is the app's own (ADR-0012). There is no other gate in front of it, so the passwords chosen here are what stands between the internet and the household's data. Use a long one for each member, used nowhere else.

Add a member, or change a member's password:

```bash
npm run user:set -- ana --role editor
```

It asks for the password twice and does not show it. The password is at least 12 characters. It is never given on the command line, so it is not in the shell's history. The first run creates the members file, readable by its owner only, with the secret that signs sessions in it. `--role` is `editor` or `viewer` (next section), and it may be left out when changing the password of someone who is already a member. Usernames are 1 to 32 letters, digits, dots, dashes or underscores, and `Ana` and `ana` are the same member.

### What each role may do

- **An editor** can do everything the app offers: name and categorise transactions, make rules, undo corrections, link and unlink transfers, confirm or dismiss recurring charges, set budget amounts and customise the dashboard.
- **A viewer** can open every page and sees the same figures as an editor, and can change nothing. The controls for changing things are not shown to them, and the app refuses a change from a viewer on the server whatever their browser sends. Next to their name the navigation says "Looking only. You cannot change anything." A viewer can sign out, and can pick their own theme, which is kept in their browser and not in the household's data.

Any other role in the members file is a mistake, and the app refuses the whole file until it is put right: nobody can sign in, and the log says the members file cannot be read. Nobody becomes an editor by a typing mistake.

The role is read from the members file at every request and is not kept in a session. To change it, run `npm run user:set -- ana --role viewer`. That command always asks for a password as well and ends the member's sessions, so they sign in again and are a viewer from then on. There is no command that changes a role alone. If the role is changed by editing the members file by hand, leaving the rest of the entry as it is, the member stays signed in and the new role holds from their next request: a page they already had open still shows its controls, and the first change they try is refused.

Remove a member:

```bash
npm run user:remove -- ana
```

Neither command needs the app stopped: the app reads the members file on every request. A password change or a removal ends that member's sessions at their next request, on every device. So does that member signing out: signing out on the phone signs out the laptop too. A session otherwise lasts 30 days.

What to expect:

- **Sign-in needs HTTPS, or a browser on the machine itself.** The session cookie is marked Secure, so a browser on another device will not keep it over plain `http://`, and signing in from there fails without saying why. Until the instance has HTTPS (#78), sign in at `http://localhost:3000` on the machine.
- **Five wrong passwords for one username lock that username for 15 minutes**, right password or not. Restarting the app clears the count.
- **A wrong username and a wrong password give the same message**, on purpose.
- **A forgotten password is replaced with `npm run user:set`.** There is no reset by email.
- **If nobody can sign in**, the app's log says why when it starts and at each attempt: the setting names no file, the file is inside the checkout, or others on the machine can read it (`chmod 600 /srv/finance-view/members.json`).
- **`/api/health` and `/api/live` answer without signing in**, and say nothing about the household.
- **The members file is a credential.** Anyone who can read it can sign in as any member. Keep its folder writable by the user the app runs as: signing out rewrites the file.

## One process at a time

The built-in database allows one process to open it. Stop the app before `npm run sync` or `npm run import:statements`, and start it again after. Running either while the app is up is not supported.

The ordinary daily sync does not need this: the running app does it itself (next section).

## The daily sync

With both `FINANCE_VIEW_SIMPLEFIN_ACCESS_FILE` and `FINANCE_VIEW_SIMPLEFIN_ACCOUNTS_FILE` in the settings file, the running app syncs with the banks by itself, about once a day. Nothing else is set up for it: no cron entry and no second process. With either line missing it does not sync by itself, and says nothing about the banks.

- **How often.** The app looks every hour, and makes at most one attempt in any 20 hours, counted from the last attempt whether it worked or not. The time of the last attempt is kept in the database, so restarting the app does not make another.
- **Where to look.** The dashboard says "Banks last synced" with a date. If the last attempt failed, the same line says so, with the day and the reason. New transactions are on the pages at the next load; nothing is restarted.
- **When it failed.** Nothing to do at first: it tries again the next day. If the reason is the same for several days, check the connections at the Bridge.
- **When it says a person has to run `npm run sync`.** The app does the ordinary sync only. It does not start one that would ask for the whole year (an account new to the accounts file, a year still owed, an account the Bridge had stopped returning and now returns), and it does not set a new account's type. Stop the app, run `npm run sync`, follow what it prints, and start the app again. The daily sync carries on from there.

## Hosted naming

Off unless you switch it on. Without it, a transaction is named by your rules and by the built-in list of well-known merchants, nothing leaves the machine, and whatever neither names waits in the review queue.

Switched on, a description that no rule and not the list can name is sent to a hosted model: Claude Haiku 5.5, through OpenRouter (ADR-0013). Read this before switching it on:

- **What is sent.** The bank's description text and the list of category names. No amount, date, balance, account or identifier. A description is whatever the bank wrote, though: it can hold a person's name (a payment to someone), a town, or part of an account number, and it is sent as written. What a rule or the built-in list names is not sent at all, so a rule keeps a description on the machine.
- **Where it goes.** To OpenRouter, and through it to the model's provider. What they keep is set by their terms and by your OpenRouter account's privacy settings; check those first.
- **What it costs.** OpenRouter bills the key per request. Give the key a spending limit at OpenRouter.
- **What comes back.** A sure answer names and categorises the transaction as a guess: it is labelled "guess" in every list until someone checks it, exactly like a guess from the built-in list. An unsure answer leaves the transaction in the review queue.
- **When it fails.** A refused, failed or unreadable answer names nothing and stops nothing: the sync or import completes, and those transactions wait in the review queue.

To switch it on, make a key at OpenRouter and save it, alone, in the key file, readable by its owner only:

```bash
chmod 600 /srv/finance-view/openrouter-key
```

Then add two lines to the settings file:

```bash
export FINANCE_VIEW_HOSTED_NAMING=on
export FINANCE_VIEW_OPENROUTER_KEY_FILE=/srv/finance-view/openrouter-key
```

From then on `npm run sync`, `npm run import:statements` and the daily sync ask the model about what they bring in. Each command adds one line of counts: how many descriptions were sent, in how many requests, and how many requests got no usable answer. The daily sync writes the same line to the app's log. The key is in none of them.

If the key file cannot be used, hosted naming stays off and the reason is said: by the commands on the terminal, and by the app in its log when it starts. The reasons are the same as for the members file: the setting names no file, the path is not absolute, the file is inside the checkout, others on the machine can read it (`chmod 600`), or it does not hold a key. A value of `FINANCE_VIEW_HOSTED_NAMING` other than `on` or `off` is reported and counts as off.

To switch it off, remove the first line, or set it to `off`. Names already given stay as they are.

A rebuild from statement files (below) names every transaction again, so with hosted naming on it sends every description in the rebuilt history that no rule and not the list names.

### The transactions already waiting

Switching it on does nothing for what is already in the review queue. For that, stop the app and run:

```bash
npm run name:waiting
```

This sends nothing. It prints how many transactions are waiting, and how many distinct descriptions would be sent in how many requests. To send them and store the answers:

```bash
npm run name:waiting -- --go
```

It prints counts only: descriptions sent, requests, how many transactions were named and how many still wait. Exit status 4 means a request got no usable answer; run it again, and it asks only about what is still waiting. Then start the app.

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

Later syncs happen by themselves while the app runs (see "The daily sync"). To sync by hand: stop the app, `npm run sync`, `npm start`. A sync that finds a new account stops again for its type. `npm run sync -- --year` asks for the whole year again; what is already there is skipped.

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
- the members file,
- the OpenRouter key file, if there is one,
- the statements folder, if you want to rebuild again later.

This copies everything under `/srv/finance-view` except the checkout and the backups themselves:

```bash
mkdir -p /srv/finance-view/backups
tar -czf /srv/finance-view/backups/finance-view-$(date +%F).tar.gz -C /srv --exclude=finance-view/app --exclude=finance-view/backups finance-view
```

A copy taken while the app runs may be half-written. A copy on the same disk does not survive that disk: copy the file to another drive as well. The backup holds a bank credential, the members file and the household's whole history: keep it on storage only the household can read. The checkout is not backed up; it is the repository and can be made again.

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
