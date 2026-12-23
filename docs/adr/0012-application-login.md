# ADR-0012: the private instance's own login is its only one

Status: proposed 2026-12-21, in the pull request for issue #77. Decided when the maintainer merges it. Supersedes the identity gate in ADR-0002 clause 4 and closes its open item "the identity gate vendor and its configuration". Everything else in ADR-0002 stands.

## Context

ADR-0002 put the private instance "at a public URL behind an identity gate, with the application's own login behind that", and left the gate's vendor open. #61 proposed a Tailscale header as the gate. ADR-0002 had already rejected tailnet-only access because a household member should not have to toggle a VPN to check a balance, and a header set by a gate is the same requirement by another route: every member's device needs the gate's software on it.

On 2026-12-07 the maintainer decided that there is no separate gate. A member needs a username and a password and nothing else on their device: no VPN, no extra app.

ADR-0001 clause 2 already says a private instance has a small number of household members with separate logins and shared data. This ADR says what that login is.

## Decision

1. **Off unless switched on.** `FINANCE_VIEW_LOGIN=required` turns the login on. Unset, the application behaves as it did before this ADR. The demo never uses it: in demo mode the setting is not read. A value that is neither unset nor `required` is an error, not "off", so a misspelt setting cannot leave an instance open.
2. **Members live in a file outside the repository**, named by `FINANCE_VIEW_USERS_FILE` and readable by its owner only. For each member it holds a username, a role and a salted password hash, and it holds the secret that signs sessions. There is no schema change and no migration. The application reads the file on every request, so a member is added, changed or removed without stopping it. A file inside the repository, or one that others on the machine can read, is refused.
3. **Two commands write the file.** `npm run user:set -- <username> --role editor|viewer` adds a member or changes a password; `npm run user:remove -- <username>` removes one. The password is typed twice at a prompt that does not echo. It is never an argument, never read from the environment and never printed, and it is at least 12 characters. There is no other way to set or reset a password.
4. **Every member can do everything, for now.** The role is stored and nothing acts on it. What a viewer may not do is #61.
5. **Passwords are hashed with scrypt from Node's own `crypto`**, with a salt per member (N=2^15, r=8, p=3, stored with each entry so the cost can be raised later). No dependency is added.
6. **A session is a signed cookie**: HttpOnly, Secure, SameSite=Lax, 30 days. It names the member, the version of their entry in the file and when it was issued, signed with HMAC-SHA256 under the file's secret. No session is stored anywhere. Every write of a member's entry gives it a new version, so changing a password or removing a member ends that member's sessions at their next request.
7. **Signing out gives the member's entry a new version.** That is the only way a signed cookie with no server-side record can be made to stop working, and it is why the application, not only the commands, writes the members file. It ends that member's sessions on all their devices, not only the one they signed out on. Other members are not affected. The application and the two commands each read the file, change it and write it back whole, and nothing locks it between the read and the write. A sign-out that lands in the few milliseconds a command takes to do the same can therefore write back the entry the command had just changed or removed, and a command can write back the version a sign-out had just replaced. The write itself is atomic, so the file is never half-written; what can be lost is one of the two changes. This is accepted, not solved.
8. **Closed by default when on.** Without a valid session every page goes to the sign-in page and every server action refuses. `/api/health` and `/api/live` stay open and say nothing about the household. With the setting on and no usable members file, the application starts and nobody can sign in.
9. **One function says who a request is from** (`identify`, reached in a request through `whoIsAsking`), and everything asks it. It is asked in two places that do not depend on each other: the proxy, which sees every request before any page, and then the page itself, through the one function every page reads the household with, and each server action. A server action can be posted to any path, the sign-in page included, so the proxy alone cannot protect one.
10. **Guessing is slowed.** After 5 wrong passwords for one username, sign-in for that username waits 15 minutes, right password or not. The count is kept in memory, for unknown usernames as for known ones.
11. **A wrong username and a wrong password look the same**: one message, and a hash is computed either way.
12. **After signing in, a person lands where they were going**, if that was a path on this site; otherwise on the dashboard.
13. **Usernames are compared without regard to case.**

## What is given up

With no gate in front, the sign-in page is the only thing between the internet and the household's data. Under ADR-0002 an attacker had to get past a gate run by someone whose business is identity, and then past this application. Now a flaw in this application's login, in the framework it runs on, or one member's weak or reused password is enough. Nothing else stands behind it.

Specifically:

- **No second factor, no passkeys, no single sign-on, no password reset by email.** A password is all a member has, and the only reset is the command, run by whoever has the machine.
- **The login is this project's own code**, written by an agent and reviewed here, not a product many people attack and repair. The tests for it are in `src/auth/`; they are the evidence, and they are not an audit.
- **The whole application faces the internet**, including the framework's own request handling in front of the first line of this project's code. A vulnerability in the framework is a vulnerability in the instance, so framework security releases have to be applied promptly.
- **The throttle is per username and in memory.** It does not stop one address trying a few passwords against many usernames, it is forgotten when the application restarts, and anyone who knows a member's username can keep that member locked out by guessing wrongly five times every 15 minutes. A rate limit by address belongs to whatever terminates HTTPS (#78).
- **A flood of made-up usernames can lock every member out, not only one.** The throttle counts at most 20,000 usernames at a time. Once it holds that many it refuses every username it is not already counting, rather than forget one and hand out fresh guesses. Someone who sends 20,000 different usernames therefore stops all members who are not already being counted from signing in, until the counts lapse about 15 minutes after the flood stops. Members already signed in are not affected.
- **A change to the members file can be lost to another made at the same instant** (clause 7). A removal undone by a sign-out at the same instant leaves that member able to sign in. When a removal matters, run `npm run user:remove` a second time: it says there is no such member once the removal has held.
- **Anything that can read the members file can sign in as anyone**, because the file holds the signing secret. It is protected by file permissions on a machine the household controls, and by nothing else. A backup of it is as sensitive as the database.
- **The cookie is Secure, so sign-in works only over HTTPS or on the machine itself.** Until #78 gives the instance HTTPS, a member on another device cannot sign in at all. That is the safe way round: a password is never sent over a network in the clear.

## Consequences

- A member needs nothing on their device but a browser.
- The identity gate, its vendor, its free tier and its configuration are no longer open questions.
- The tier-3 surface grows, and all of it but the sign-in page's markup is under paths that are already tier 3: `src/auth/` (the members file, sessions, the throttle, the two server actions and the two commands' logic) and `src/proxy.ts`.
- A new page that reads the household through `getHousehold`, and a new server action, are closed by the proxy at once; `src/auth/closed.test.ts` lists pages, route handlers and actions itself and fails on one that does not ask.
- #61 can make `viewer` read-only by acting on the role `whoIsAsking` already returns.
- Signing out on one device signs the member out everywhere. If that proves a nuisance, per-session records are a later ADR and a schema change.

## Rejected

- **An identity gate in front, as ADR-0002 had it.** Decided against by the maintainer on 2026-12-07: it puts another vendor, and for the Tailscale form another app, between a member and a balance.
- **A hosted identity provider or single sign-on.** A hosted service is a maintainer decision by `docs/AI-GOVERNANCE.md`, and the decision was not to have one.
- **Members in the database.** It would need a schema change and a migration, and the demo, which shares the schema, has no members.
- **Sessions stored on the server.** They would make signing out one device possible, at the cost of a table or a second file the application writes on every sign-in. A version per member does the two things that matter, ending sessions on a password change and on removal, with no stored sessions.
- **bcrypt or argon2.** Each is a new dependency with native code. scrypt is in Node.
- **Relying on the proxy alone.** A matcher change, a server action posted to an open path, or a flaw in how the framework decides to run the proxy would then open everything at once.
- **Telling a person which of the username and the password was wrong.** It confirms who the members are to anyone who asks.
