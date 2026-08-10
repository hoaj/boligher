/** Run async work over a list with bounded concurrency, preserving order. */
export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;

  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = cursor++;
      if (index >= items.length) return;
      results[index] = await fn(items[index]!, index);
    }
  });

  await Promise.all(workers);
  return results;
}

/**
 * Retry with exponential backoff and jitter. Extraction failures are usually
 * either a rate limit or the model emitting JSON that misses the schema —
 * both are worth one more attempt before giving up on the post.
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  { attempts = 3, baseMs = 800, label = "task" }: { attempts?: number; baseMs?: number; label?: string } = {},
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt === attempts) break;
      const delay = baseMs * 2 ** (attempt - 1) * (0.5 + Math.random());
      console.warn(`  ${label} failed (attempt ${attempt}/${attempts}), retrying in ${Math.round(delay)}ms`);
      await Bun.sleep(delay);
    }
  }
  throw lastError;
}

/** Error → string, without the `instanceof Error` ternary at six call sites. */
export function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** One hasher construction; `chars` truncates the hex digest. */
export function sha256Hex(input: string, chars?: number): string {
  const digest = new Bun.CryptoHasher("sha256").update(input).digest("hex");
  return chars === undefined ? digest : digest.slice(0, chars);
}
