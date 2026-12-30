import { CompletionFailure, type CompletionClient } from "./model";
import type { RenderedPrompt } from "./prompt";

/*
 * The hosted model (ADR-0013): OpenRouter's chat completions endpoint, called
 * with fetch and no SDK. This is the only file in src/ that names a model host,
 * and the only naming code that makes a request. It is not in the demo's image
 * (scripts/check-container.sh), and nothing constructs the client unless a
 * private instance has opted in (src/naming/hosted.ts).
 */

export const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
/** The model the maintainer chose (issue #3, 2026-12-16). Changing it is the maintainer's decision. */
export const HOSTED_MODEL = "anthropic/claude-haiku-5.5";
/** Room for 25 short answers. */
const MAX_ANSWER_TOKENS = 2000;
const REQUEST_TIMEOUT_MS = 60_000;

/**
 * The whole body of a request: the model, the two messages of the rendered
 * prompt and two fixed numbers. The eval gate keys its recordings on this
 * (evals/harness.ts), so anything that changes what is sent needs a new recording.
 */
export function requestBody(prompt: RenderedPrompt) {
  return {
    model: HOSTED_MODEL,
    temperature: 0,
    max_tokens: MAX_ANSWER_TOKENS,
    messages: [
      { role: "system", content: prompt.system },
      { role: "user", content: prompt.user },
    ],
  };
}

export type Post = (url: string, init: { headers: Record<string, string>; body: string }) => Promise<{ status: number; json(): Promise<unknown> }>;

const post: Post = (url, init) => fetch(url, { method: "POST", headers: init.headers, body: init.body, redirect: "error", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });

export class OpenRouterClient implements CompletionClient {
  readonly id = "openrouter";
  /** Private to the object, so printing or serialising the client cannot show it. */
  readonly #key: string;
  readonly #post: Post;

  constructor(key: string, send: Post = post) {
    this.#key = key;
    this.#post = send;
  }

  /** Throws CompletionFailure with a status code or a few fixed words. Nothing from the response or the key is in it. */
  async complete(prompt: RenderedPrompt): Promise<string> {
    let response: Awaited<ReturnType<Post>>;
    try {
      response = await this.#post(OPENROUTER_URL, {
        headers: { Authorization: `Bearer ${this.#key}`, "Content-Type": "application/json" },
        body: JSON.stringify(requestBody(prompt)),
      });
    } catch (error) {
      throw new CompletionFailure(error instanceof Error && error.name === "TimeoutError" ? "timed out" : "no connection");
    }
    if (response.status !== 200) throw new CompletionFailure(`HTTP ${response.status}`);
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new CompletionFailure("answer that is not JSON");
    }
    const content = (body as { choices?: { message?: { content?: unknown } }[] } | null)?.choices?.[0]?.message?.content;
    if (typeof content !== "string") throw new CompletionFailure("answer with no text");
    return content;
  }
}
