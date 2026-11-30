import type { CategoryId } from "@/domain/categories";

/**
 * The provider interface from ADR-0003. Rules run first; a provider handles
 * what the rules cannot. A provider receives the bank's description and
 * nothing else: no amount, date, balance or account. It returns a readable name
 * and category, or says it is not sure. Its answer has no field through which
 * it could write an amount, date or balance.
 */
export interface NamingInput {
  description: string;
}

export type NamingSuggestion =
  | { confident: true; readableName: string; categoryId: CategoryId }
  | { confident: false };

export interface NamingProvider {
  readonly id: string;
  suggest(inputs: readonly NamingInput[]): Promise<NamingSuggestion[]>;
}

/**
 * Milestone 1's only provider. It calls no model and makes no network request.
 * By default it is never sure, so anything the rules miss stays unnamed and
 * goes to the review queue. Tests can give it fixed answers.
 */
export class FakeNamingProvider implements NamingProvider {
  readonly id = "fake";
  readonly calls: NamingInput[][] = [];

  constructor(private readonly answers: Readonly<Record<string, NamingSuggestion>> = {}) {}

  async suggest(inputs: readonly NamingInput[]): Promise<NamingSuggestion[]> {
    this.calls.push([...inputs]);
    return inputs.map((i) => this.answers[i.description] ?? { confident: false });
  }
}

export function defaultNamingProvider(): NamingProvider {
  return new FakeNamingProvider();
}
