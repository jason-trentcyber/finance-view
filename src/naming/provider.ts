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

/**
 * Asks each provider in turn, and each only about what the ones before it were
 * not sure of. A private instance with hosted naming on uses it to put the
 * merchant list before the model (ADR-0013), so a description the list names is
 * never sent anywhere. It makes no request itself.
 */
export class InOrderProvider implements NamingProvider {
  readonly id: string;

  constructor(private readonly providers: readonly NamingProvider[]) {
    this.id = providers.map((p) => p.id).join(", then ");
  }

  async suggest(inputs: readonly NamingInput[]): Promise<NamingSuggestion[]> {
    const out: NamingSuggestion[] = inputs.map(() => ({ confident: false }));
    let left = inputs.map((_, i) => i);
    for (const provider of this.providers) {
      if (left.length === 0) break;
      const answers = await provider.suggest(left.map((i) => inputs[i]!));
      const unsure: number[] = [];
      left.forEach((i, k) => {
        const answer = answers[k];
        if (answer?.confident) out[i] = answer;
        else unsure.push(i);
      });
      left = unsure;
    }
    return out;
  }
}

/**
 * The provider with no setting switched on, and the only one the demo ever has:
 * the built-in merchant list. A private instance that has opted in to hosted
 * naming gets its provider from src/naming/hosted.ts instead.
 */
export function defaultNamingProvider(): NamingProvider {
  return new MerchantListProvider();
}
