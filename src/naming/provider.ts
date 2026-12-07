import type { CategoryId } from "@/domain/categories";
import { findMerchant } from "./merchants";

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
 * A provider for tests. It calls no model and makes no network request. By
 * default it is never sure, so anything the rules miss stays unnamed and goes
 * to the review queue. Tests can give it fixed answers.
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

/**
 * The built-in list of well-known merchants (src/naming/merchants.ts). It is
 * sure only when a description plainly names one, and its answer is stored as
 * a guess (status "provider") that a person can see and change. It is a fixed
 * list: no model, no network request, the same answer every time.
 */
export class MerchantListProvider implements NamingProvider {
  readonly id = "merchant-list";

  async suggest(inputs: readonly NamingInput[]): Promise<NamingSuggestion[]> {
    return inputs.map(({ description }) => {
      const merchant = findMerchant(description);
      return merchant ? { confident: true, readableName: merchant.name, categoryId: merchant.categoryId } : { confident: false };
    });
  }
}

export function defaultNamingProvider(): NamingProvider {
  return new MerchantListProvider();
}
