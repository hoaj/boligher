import { expect, test } from "bun:test";

// feedback.ts opens the pool on import; the rule under test never touches it.
process.env.DATABASE_URL ??= "postgresql://localhost:5432/unused";
const { FEEDBACK_MAX, feedbackText } = await import("./feedback");

test("keeps what was written, trimmed", () => {
  expect(feedbackText("  Jeg bruger siden hver dag\n")).toBe("Jeg bruger siden hver dag");
});

test("nothing to store is null, whatever shape it came in", () => {
  for (const v of ["", "  \n", "\0", null, undefined, 7, {}, ["tekst"]]) expect(feedbackText(v)).toBeNull();
});

test("a NUL is dropped, since Postgres refuses it", () => {
  expect(feedbackText("a\0b")).toBe("ab");
});

test("the length is bounded", () => {
  expect(feedbackText("x".repeat(FEEDBACK_MAX + 1))).toHaveLength(FEEDBACK_MAX);
});
