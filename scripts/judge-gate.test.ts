import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { problems, split } from "./judge-gate";

// scripts/judge-gate.ts decides what the weekly judge's pull request may change.
const FILE = "src/prompt.ts";
const main = readFileSync(join(import.meta.dir, "..", FILE), "utf8");
const END = "costs a reader a wasted\n  application.`;";
const rule = (t: string) => t.replace(END, "costs a reader a wasted\n  application.\n- A planted rule.`;");

test("the gate reads main's prompt, escaped backticks and all", () => {
  const s = split(main)!;
  expect(s.prompt).toContain("\\`restrictions\\`");
  expect(s.prompt.endsWith("application.")).toBe(true);
  expect(main).toContain(END);
});

test("a new rule in SYSTEM_PROMPT passes", () => {
  expect(problems([FILE], main, rule(main))).toEqual([]);
});

test("another file, the user prompt, or the schema does not", () => {
  expect(problems([FILE, "src/schema.ts"], main, rule(main))).toEqual([`only ${FILE} may change, not src/schema.ts`]);
  expect(problems([FILE], main, rule(main).replace('"[WRAPPER]"', '"[WRAPPED]"').replace("`[WRAPPER]`", "`[WRAPPED]`"))).toEqual([
    `something besides SYSTEM_PROMPT's text changed in ${FILE}`,
  ]);
  expect(problems(["src/schema.ts"], main, main)).toEqual([`only ${FILE} may change, not src/schema.ts`, `${FILE} is unchanged`]);
});

test("the prompt must change, stay plain text, and end where it ended", () => {
  expect(problems([FILE], main, main)).toEqual(["SYSTEM_PROMPT is unchanged"]);
  expect(problems([FILE], main, rule(main).replace("A planted rule.", "A planted ${process.env.X}."))).toEqual(["SYSTEM_PROMPT may not interpolate"]);
  // a trailing backslash escapes the closing backtick: the template would run on into the code
  expect(problems([FILE], main, main.replace(END, "costs a reader a wasted\n  application.\\`;"))).toEqual(["SYSTEM_PROMPT is gone, doubled, or not a plain template"]);
  expect(problems([FILE], main, main.replace("export const SYSTEM_PROMPT = `", "export const SYSTEM_PROMPT = String.raw`"))).toEqual(["SYSTEM_PROMPT is gone, doubled, or not a plain template"]);
});
