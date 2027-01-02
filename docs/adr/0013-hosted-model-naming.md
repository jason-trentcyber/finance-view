# ADR-0013: a hosted model may name what the rules and the list cannot, on a private instance that opts in

Status: proposed 2026-12-30, in the pull request for issue #3. Decided when the maintainer merges it. Settles the hosted-model part of ADR-0003's open item "which local and hosted models"; the local model stays open. Supersedes one sentence of ADR-0009, the first item of its decision 3, which names a test that allows exactly two providers; the rest of ADR-0009 stands, its decision 1 included.

## Context

ADR-0003 says rules run first and a model handles the remainder, behind a provider interface, with hosted processing opt-in and sending minimal transaction descriptions only (clauses 5, 7 and 8), and that a model never writes an amount, date or balance (clause 9). It left the models open until the eval gate existed. ADR-0009 allowed a fixed list as a provider and said any other provider, model-backed or not, needs a new ADR; a model-backed one also needs the opt-in of ADR-0003 clause 8, and the demo keeps refusing it.

The maintainer decided the model and approved its cost on 2026-12-16, and the mechanism on 2026-12-30, both recorded on issue #3. This ADR writes those decisions down. It decides nothing they did not.

## Decision

1. **A model-backed naming provider is allowed outside the demo**, under the opt-in of ADR-0003 clause 8. The image the demo runs holds no such provider and does not contain the host's name (ADR-0009 decision 1, unchanged).
2. **The hosted model is Claude Haiku 5.5, reached through OpenRouter**: OpenRouter's chat completions endpoint, called with `fetch` and no SDK, the model named in one constant (`anthropic/claude-haiku-5.5` in `src/naming/openrouter.ts`). Changing the model, or adding a second provider or a setting to choose between models, is a maintainer decision and a new ADR. No local model is built; the interface still admits one.
3. **Off by default.** It is on only with `FINANCE_VIEW_HOSTED_NAMING=on` and `FINANCE_VIEW_OPENROUTER_KEY_FILE` naming a file outside the checkout that only its owner can read. Anything else about the two settings is refused the way the members file is (ADR-0012), and refused means off: the instance names with the built-in list alone and says why. Demo mode reads neither setting.
4. **Order.** A person's rules, then the built-in merchant list, then the model for what is left. A description a rule or the list names is never sent.
5. **What is sent.** The description text and the fixed list of category names, in requests of at most 25 descriptions, each distinct description once. No amount, date, balance, account or identifier, and nothing else of the household.
6. **What comes back.** A confident answer is stored the way a merchant-list guess is: status `provider`, a guess a person can see and change. An unsure answer leaves the transaction waiting for review. A category that is not one of the product's counts as unsure. The answer is read for a name and a category only, so a completion has no way to write an amount, a date or a balance.
7. **Failure names nothing and stops nothing.** A refused, failed or unreadable answer leaves its transactions waiting for review, and the import or sync completes. The key appears in no log, status or page.
8. **Where the model is called.** At ingestion: `npm run sync`, `npm run import:statements` and the daily sync. For the transactions already waiting on an instance there is one command, `npm run name:waiting`, run with the app stopped: without `--go` it prints how many descriptions would be sent and sends nothing, and it prints counts only. Nothing else calls it: not opening the database, not undoing a correction, not a page.
9. **The eval gate applies** (`docs/AI-GOVERNANCE.md`), because this is the model-dependent part of the product. `npm run eval` replays recorded completions keyed on the whole request and never calls the model; `npm run eval:record` is the maintainer's, needs the key file and refuses when `CI` is set. The "Eval gate" CI job is required to merge.
10. **What enforces it.** This replaces the test ADR-0009 decision 3 named:
    - `src/naming/provider.test.ts`, "ADR-0013: the naming providers in the code are these four, and only the hosted client can make a request" and "ADR-0013: the hosted provider is reached only from the commands and the daily sync, which the demo's bundle leaves out". The first fails if a class implementing `NamingProvider` is added or renamed, if the list, the fake, the chain, the model provider or the prompt gains an import or a way to make a request, or if any file but `src/naming/openrouter.ts` names the host.
    - `src/naming/hosted.test.ts`: off by default, the key file's refusals, "check 8" (the captured request holds no amount, date, balance or account identifier) and "check 7" (a completion that tries to write them leaves the bank's record as it arrived).
    - `scripts/check-container.sh`, which now also fails the image if `openrouter.ai` is in it.
    - `evals/harness.test.ts` and the "Eval gate" job.

## Consequences

- A private instance that opts in sends bank description text to OpenRouter and, through it, to the model's provider. A description is whatever the bank wrote: it can hold a person's name (a payment to someone), part of an account number, a town or a date. That text is sent as it is, less runs of white space and anything past 200 characters. Rules and the merchant list are tried first, so what a rule names stays on the machine; a household that wants a description kept there can make a rule for it.
- What OpenRouter and the model's provider keep of a request is governed by their terms and the account's settings, not by this repository. Nothing here checks it.
- With hosted naming on, rebuilding history from statement files asks the model about every description in the rebuilt history that no rule and not the list names, since the rebuild names everything again.
- A guess from the model and a guess from the list are stored the same way and read the same on a page. Which of the two named a transaction is not recorded.
- The demo is unchanged: it names from the list, sends nothing, and its image is checked for the host.
- A change to the prompt, the parser's reading, the batch size or the model changes what is sent or how it is read, so the recorded completions have to be recorded again by the maintainer before the gate passes.
- ADR-0009's consequence stands for anything further: another provider needs another ADR.

## Rejected

- **A provider SDK.** One endpoint and one JSON body do not need a dependency, and the image check is simpler with none.
- **A local model in this issue.** The interface admits one; choosing and measuring it is its own decision.
- **Sending amounts or dates to help the model.** ADR-0003 clause 8 says descriptions only, and sending full statements is a separate authorisation.
- **Calling the model when the app opens its database, or when a correction is undone.** Those paths run without anyone having asked for a sync or an import; a request from them would be a surprise.
- **Recording which provider made a guess.** It needs a schema change, and the planning note says a model's answer is stored the way a list guess is.
