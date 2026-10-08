import { APICallError, RetryError } from "ai";
import { describe as group, expect, test } from "bun:test";
import { providerNeverAnswered } from "./runner";

const apiError = (statusCode: number) =>
  new APICallError({
    message: `HTTP ${statusCode}`,
    url: "https://api.deepinfra.com/v1/openai/chat/completions",
    requestBodyValues: {},
    statusCode,
  });

group("providerNeverAnswered", () => {
  test("a timeout never reached a verdict", () => {
    const error = new Error("The operation timed out.");
    error.name = "TimeoutError";
    expect(providerNeverAnswered(error)).toBe(true);
  });

  test("an abort never reached a verdict", () => {
    const error = new Error("aborted");
    error.name = "AbortError";
    expect(providerNeverAnswered(error)).toBe(true);
  });

  test("an empty balance, rate limits and 5xx never reached a verdict", () => {
    expect(providerNeverAnswered(apiError(402))).toBe(true);
    expect(providerNeverAnswered(apiError(429))).toBe(true);
    expect(providerNeverAnswered(apiError(500))).toBe(true);
    expect(providerNeverAnswered(apiError(503))).toBe(true);
  });

  test("the SDK's own retry wrapper is read through to its last error", () => {
    const wrap = (lastError: unknown) =>
      new RetryError({ message: "Failed after 3 attempts.", reason: "maxRetriesExceeded", errors: [lastError] });
    expect(providerNeverAnswered(wrap(apiError(503)))).toBe(true);
    expect(providerNeverAnswered(wrap(apiError(429)))).toBe(true);
    expect(providerNeverAnswered(wrap(apiError(400)))).toBe(false);
  });

  // The distinction the failure cooldown rests on: these are the model
  // answering, so the post really is the thing that could not be parsed.
  test("a schema mismatch is a verdict on the post", () => {
    expect(providerNeverAnswered(new TypeError("invalid enum value"))).toBe(false);
  });

  test("a 4xx that is not a rate limit is a verdict", () => {
    expect(providerNeverAnswered(apiError(400))).toBe(false);
    expect(providerNeverAnswered(apiError(422))).toBe(false);
  });
});
