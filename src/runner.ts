import { APICallError, RetryError } from "ai";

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
 * Did the provider ever hand back a verdict? A timeout, a 402, a 429 or a 5xx
 * means no: nothing was generated, nothing was billed, and the post itself is
 * still unexamined. 402 is an empty DeepInfra balance — two days of it
 * (2026-09-23) benched 134 good posts for a week before this line existed. Callers use this to keep an outage out of a failure log that is
 * meant to record "the model could not parse this text".
 */
export function providerNeverAnswered(error: unknown): boolean {
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return true;
  }
  // The SDK's own retries wrap the last APICallError in a RetryError, and it
  // only retries 408/409/429/5xx - so a wrapped busy/rate-limit answer is an
  // outage too. Missing this benched two good posts on 2026-10-08.
  if (RetryError.isInstance(error)) return providerNeverAnswered(error.lastError);
  const status = APICallError.isInstance(error) ? error.statusCode : undefined;
  return status === 402 || status === 429 || (status !== undefined && status >= 500);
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

const attempts = new Map<string, { n: number; resetAt: number }>();

/**
 * Fixed-window counter for the credential routes. Lives here rather than in
 * server.ts only so it can be tested without booting the server.
 *
 * ponytail: in-process, so it resets on deploy and counts per container. Fine
 * while the web service runs a single replica; move it to Postgres if it ever
 * scales out.
 */
export function tooManyAttempts(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  // Unbounded growth is the attacker's other lever: every miss invents a key.
  // What must NOT happen is a flood of invented keys evicting the one counter
  // that is guarding a real account — clearing the map, or dropping the oldest
  // entry, both hand that away for the price of 5.000 requests. So only expired
  // entries go, and then only single-miss ones, which cost nothing to forget.
  // Anything above that is real repeat traffic and is allowed to occupy memory.
  if (attempts.size > 5_000) {
    for (const [seenKey, seen] of attempts) {
      if (seen.resetAt <= now || seen.n === 1) attempts.delete(seenKey);
    }
  }
  const seen = attempts.get(key);
  if (!seen || seen.resetAt <= now) {
    attempts.set(key, { n: 1, resetAt: now + windowMs });
    return false;
  }
  seen.n += 1;
  return seen.n > limit;
}

/** One hasher construction; `chars` truncates the hex digest. */
export function sha256Hex(input: string | Uint8Array, chars?: number): string {
  const digest = new Bun.CryptoHasher("sha256").update(input).digest("hex");
  return chars === undefined ? digest : digest.slice(0, chars);
}
