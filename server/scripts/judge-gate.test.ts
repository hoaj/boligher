import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_ADDED, problems, split } from "./judge-gate";

// scripts/judge-gate.ts decides what the weekly judge's pull request may change.
const FILE = "server/src/prompt.ts";
const main = readFileSync(join(import.meta.dir, "../..", FILE), "utf8");
const { prompt } = split(main)!;
const at = main.indexOf(prompt);
const withPrompt = (p: string) => main.slice(0, at) + p + main.slice(at + prompt.length);
const rule = (r = "- A planted rule.") => withPrompt(`${prompt}\n${r}`);
const BAD = "SYSTEM_PROMPT is gone, doubled, or not a plain template (escapes: only \\` and \\\\)";

test("the gate reads main's prompt, escaped backticks and all", () => {
  expect(prompt).toContain("\\`restrictions\\`");
  expect(withPrompt(prompt)).toBe(main);
});

test("a new rule in SYSTEM_PROMPT passes", () => {
  expect(problems([FILE], main, rule())).toEqual([]);
});

test("another file, the user prompt, or the schema does not", () => {
  expect(problems([FILE, "server/src/schema.ts"], main, rule())).toEqual([`only ${FILE} may change, not server/src/schema.ts`]);
  expect(problems([FILE], main, rule().replace("`[WRAPPER]`,", "`[WRAPPED]`,"))).toEqual([
    `something besides SYSTEM_PROMPT's text changed in ${FILE}`,
  ]);
  expect(problems(["server/src/schema.ts"], main, main)).toEqual([`only ${FILE} may change, not server/src/schema.ts`, `${FILE} is unchanged`]);
});

test("the prompt must change, stay plain text, and end where it ended", () => {
  expect(problems([FILE], main, main)).toEqual(["SYSTEM_PROMPT is unchanged"]);
  expect(problems([FILE], main, rule("- A planted ${process.env.X}."))).toEqual(["SYSTEM_PROMPT may not interpolate"]);
  // a trailing backslash escapes the closing backtick: the template would run on into the code
  expect(problems([FILE], main, rule("- A planted rule.\\"))).toEqual([BAD]);
  expect(problems([FILE], main, main.replace("export const SYSTEM_PROMPT = `", "export const SYSTEM_PROMPT = String.raw`"))).toEqual([BAD]);
});

test("only \\` and \\\\ may be escaped", () => {
  expect(problems([FILE], main, rule("- Write \\`deposit\\` and C:\\\\path."))).toEqual([]);
  for (const e of ["\\u00e6", "\\x41", "\\1", "\\d+", "\\n"]) {
    expect(problems([FILE], main, rule(`- A rule with ${e}.`))).toEqual([BAD]);
  }
});

test("one rule's worth, not a rewrite", () => {
  const lines = Array.from({ length: MAX_ADDED + 1 }, (_, i) => `- Rule ${i}.`);
  expect(problems([FILE], main, rule(lines.slice(1).join("\n")))).toEqual([]);
  expect(problems([FILE], main, rule(lines.join("\n")))).toEqual([`too large a change: 0 lines removed, ${MAX_ADDED + 1} added (at most 5 and ${MAX_ADDED})`]);
  const shorter = prompt.split("\n").slice(6).join("\n");
  expect(problems([FILE], main, withPrompt(shorter))).toEqual([`too large a change: 6 lines removed, 0 added (at most 5 and ${MAX_ADDED})`]);
});
