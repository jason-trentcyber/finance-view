/** Where a command writes: one line at a time, to the terminal or to a test. */
export type Writer = (line: string) => void;

/**
 * What the three commands that work on real data (`simplefin:claim`, `sync`, `import:statements`) are given.
 * The files run by `npm` pass the process's own values; a test passes scratch ones.
 */
export interface CommandContext {
  args: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
  cwd: string;
  /** What the command writes to standard output. */
  out: Writer;
  /** What the command writes to standard error. */
  err: Writer;
}

/**
 * Runs a command's body and turns how it ended into an exit code: a refusal is 2 and says why; anything
 * unexpected is 1 and is named by its type only, since its message is not known to be free of real data.
 */
export async function exitCodeOf(body: () => Promise<number>, err: Writer, isRefusal: (error: unknown) => error is Error): Promise<number> {
  try {
    return await body();
  } catch (error) {
    if (isRefusal(error)) {
      err(`refused: ${error.message}`);
      return 2;
    }
    err(`failed: ${error instanceof Error ? error.name : "unknown error"}`);
    return 1;
  }
}
