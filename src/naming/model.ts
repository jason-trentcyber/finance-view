import { batchesOf, parseCompletion, renderPrompt, sendable, UnreadableAnswer, type RenderedPrompt } from "./prompt";
import type { NamingInput, NamingProvider, NamingSuggestion } from "./provider";

/*
 * A naming provider that asks a model (ADR-0013). It makes no request itself:
 * it is given something that completes a prompt. On a private instance that is
 * the hosted model (src/naming/openrouter.ts); in the eval gate it is a replay
 * of recorded completions (evals/harness.ts), so the gate measures this code.
 */

/** Completes one rendered prompt and returns the model's text. */
export interface CompletionClient {
  readonly id: string;
  complete(prompt: RenderedPrompt): Promise<string>;
}

/**
 * Why a request got no usable answer, in a few fixed words chosen by the client:
 * a status code, "timed out". Never text from the response, the request or the key.
 */
export class CompletionFailure extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = "CompletionFailure";
  }
}

export interface ModelNamingReport {
  /** Requests made. */
  requests: number;
  /** Distinct descriptions sent in them. */
  descriptions: number;
  /** One reason for each request that got no usable answer. */
  failures: string[];
}

function reasonOf(error: unknown): string {
  if (error instanceof CompletionFailure) return error.reason;
  if (error instanceof UnreadableAnswer) return "unreadable answer";
  // Named by its type only: its message is not known to be free of the key or of a description.
  return `unexpected error (${error instanceof Error ? error.name : "unknown"})`;
}

export class ModelNamingProvider implements NamingProvider {
  readonly id: string;
  private requests = 0;
  private descriptions = 0;
  private readonly failures: string[] = [];

  constructor(private readonly client: CompletionClient) {
    this.id = client.id;
  }

  /**
   * Never throws. A request that is refused, fails or cannot be read names
   * nothing: its descriptions come back "not sure", so their transactions wait
   * for review, and whatever called this carries on.
   */
  async suggest(inputs: readonly NamingInput[]): Promise<NamingSuggestion[]> {
    const answers = new Map<string, NamingSuggestion>();
    for (const batch of batchesOf(inputs.map((i) => i.description))) {
      this.requests += 1;
      this.descriptions += batch.length;
      try {
        const suggestions = parseCompletion(await this.client.complete(renderPrompt(batch)), batch.length);
        batch.forEach((description, i) => answers.set(description, suggestions[i] ?? { confident: false }));
      } catch (error) {
        this.failures.push(reasonOf(error));
      }
    }
    return inputs.map((i) => answers.get(sendable(i.description)) ?? { confident: false });
  }

  /** Counts and fixed words only: safe to print. */
  report(): ModelNamingReport {
    return { requests: this.requests, descriptions: this.descriptions, failures: [...this.failures] };
  }
}

/** One line about what was sent, for a command or a log. Counts only. */
export function describeReport(report: ModelNamingReport): string {
  const failed = report.failures.length ? `, ${report.failures.length} with no usable answer (${[...new Set(report.failures)].join(", ")})` : "";
  return `hosted naming: ${report.descriptions} description(s) sent in ${report.requests} request(s)${failed}`;
}
