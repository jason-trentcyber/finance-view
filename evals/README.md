# The eval gate for transaction naming

The model-dependent part of this product is naming and categorising the transactions that no rule and not the built-in merchant list can name (ADR-0003, ADR-0013). This folder holds the check that stops that part regressing unnoticed. The rule it enforces is in `docs/AI-GOVERNANCE.md`, "Eval gate".

## What is here

| File | What it is |
|---|---|
| `golden.ts` | The golden set: invented bank descriptions, each with the readable name and category a careful person would give, or labelled uncertain with the reason nobody could say. No real transaction text is in it and none may be added. |
| `recordings/` | One file per rendered prompt: the request as it was sent, and the model's completion as it came back. Written only by `npm run eval:record`. Never written by hand and never by an agent. |
| `baseline.json` | The three figures a run is held to. Set by the maintainer. |
| `harness.ts` | The replay, the three metrics, the comparison with the baseline and the proof that each metric can fail. |
| `run.ts`, `record.ts` | `npm run eval` and `npm run eval:baseline`; `npm run eval:record`. |
| `harness.test.ts`, `golden.test.ts` | Tests of the harness and of the set. They use completions written by hand inside the test, in a scratch folder, and never touch `recordings/`. |

## What a run does

`npm run eval` runs the product's own provider (`src/naming/model.ts`: the batching, the prompt, the parser) over the golden set, with the model replaced by a replay of the recordings. It makes no request and needs no key. It is the "Eval gate" job in CI, on every pull request, whatever files changed.

- **A recording is keyed on the whole request**: the model, both messages and the two fixed numbers. So a change to the prompt's wording, the category list, the batch size, the golden descriptions or the model asks for a recording that is not there.
- **An unrecorded prompt is a hard failure.** The run fails, says how many prompts are unrecorded, and reports no metric. A recording nobody uses any more, a file that is not a recording, and a recording whose request was edited after it was named also fail the run.
- **Three metrics**, each a count out of a total:
  - readable-name accuracy: of the examples a person can attribute, how many were answered surely with that merchant's name, in any accepted spelling, ignoring capitals and punctuation;
  - category accuracy: of the same examples, how many were answered surely with that category;
  - uncertain answered with confidence: of the examples labelled uncertain, how many were named anyway. This is the invented merchant, and lower is better.
- **Each metric is held to the baseline** as a fraction. Worse than the baseline fails the run. Better passes and says so; raising the baseline is a separate decision.
- **A metric is gated only once it is shown able to fail.** For each metric the run answers the golden set perfectly except in that one way (every name wrong, or every category wrong, or every uncertain example named), reads those answers through the same parser, and checks that the metric falls below the baseline. If it does not, the run prints the metric, says it is not gated and gives the reason. A baseline already at the worst possible value is how that happens.
- **In CI the run fails if a model provider's credential is in its environment**, naming the variable. The job is given no secret.

## Recording, which only the maintainer does

Recording is the one step that calls the model and costs money. It needs the OpenRouter key in a file outside every checkout, readable by its owner only, and it refuses to run when `CI` is set.

```bash
export FINANCE_VIEW_OPENROUTER_KEY_FILE=/path/outside/the/repository/openrouter-key
npm run eval:record
```

It records every rendered prompt that has no recording, removes recordings no prompt uses, and prints counts. `npm run eval:record -- --all` records everything again. What is sent is the golden set's invented descriptions and the category list.

Then:

```bash
npm run eval:baseline   # the first time, or to change the baseline on purpose
npm run eval
```

and commit `evals/recordings/` and `evals/baseline.json`. Read the recordings' diff before committing: it is the model's behaviour changing.

Adding `baseline.json` for the first time is allowed under a pull request's own label. After that, "PR lint" fails any pull request that changes, removes or renames it without the `agent:human` label.

## When the gate fails on a pull request

- **Unrecorded prompts**: the pull request changed what is sent. The maintainer records again and looks at what moved.
- **A metric below the baseline**: the change made naming worse on the golden set. Fix the change. If the new behaviour is the intended one, the maintainer decides whether the baseline moves; an agent does not edit it.
- **If the model does not meet the golden set**, the figures are reported on the issue and the model is not changed without asking.

## Adding to the golden set

Invent the description. Do not copy one from a statement, a screenshot or an export: a real description belongs to a household. `evals/candidates/` is ignored by git for the same reason. An example the built-in merchant list already names does not belong here, since it is never sent to a model; `golden.test.ts` fails on one. A new example changes a rendered prompt, so it needs a new recording.
