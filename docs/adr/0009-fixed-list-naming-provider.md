# ADR-0009: a fixed list may name transactions in the image; nothing that calls a model or the network may

Status: proposed 2026-12-09, in the pull request for issue #59. Decided when the maintainer merges it. Supersedes one sentence of clause 5 of ADR-0005, "no model call: the fake naming provider is the only provider in the code and the image"; the rest of that clause and that ADR stand. The first item of decision 3, the test that allows exactly two providers, is superseded by ADR-0013.

## Context

ADR-0005 clause 5 keeps the public demo free of new input surfaces: no upload, no bank connection, no model call. It said this by naming the one provider allowed, the fake, which is never sure of anything.

Issue #59 adds a built-in list of well-known merchants (`src/naming/merchants.ts`), used through the provider slot ADR-0003 describes and made the default on every instance, the demo included. It is a fixed list in the repository: the same description always gets the same answer, it reads nothing but the description, and it makes no request. That fits the purpose of clause 5 but not its wording, which named one class rather than saying what a provider may not do.

## Decision

1. **The image holds no naming provider that calls a model or makes a network request.** This replaces the sentence above. "No model call" in clause 5 stands.
2. **A provider that answers from a fixed list in the repository is allowed**, because it calls no model, makes no request and answers the same way every time. The built-in merchant list is one. Under `docs/AI-GOVERNANCE.md` it is naming by rules, tested with ordinary tests rather than the eval gate.
3. **What enforces it:**
   - `src/naming/provider.test.ts`, "ADR-0009: every naming provider in the code is a fixed list or the fake, and none can make a request". It finds every class in `src/` that implements `NamingProvider`, fails if one is not `FakeNamingProvider` or `MerchantListProvider`, and fails if a file holding a provider imports anything beyond its own modules or uses `fetch`, `XMLHttpRequest`, `WebSocket` or Node's network modules.
   - `src/naming/merchants.test.ts`, "check 7: a request leaving the machine". It runs the list over its whole fixture with `fetch` replaced by a function that fails the test.
   - `scripts/check-container.sh`, which already fails the image build if a model SDK or a model host is in the image.

## Consequences

- A private instance and the demo both guess well-known merchants, marked as guesses, with nothing leaving the process.
- Adding any other provider, model-backed or not, fails the test in decision 3 and needs a new ADR. A model-backed provider also needs the opt-in of ADR-0003 clause 8, and the demo keeps refusing it under clause 5.

## Rejected

- **Leaving ADR-0005 as written and keeping the fake as the demo's provider.** The demo would then name fewer transactions than a private instance, through a different path, and the parity test (ADR-0005 clause 2) would compare against a household the demo never shows.
- **Writing the list into the seed rules instead of a provider.** Rules are a person's or the seed's and always win; a guess has to stay distinguishable from both and give way to them (issue #59).
