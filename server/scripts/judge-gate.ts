/**
 * What a pull request of the weekly judge (server/judge/README.md) may change: the
 * text of SYSTEM_PROMPT in server/src/prompt.ts, and nothing else — not the schema,
 * not buildUserPrompt, not another file. A prompt fix needs no SCHEMA_VERSION
 * bump (AGENTS.md, "Cost discipline"), so the version may not move either.
 * .github/workflows/judge-gate.yml runs main's copy of this on every
 * claude/judge-* pull request.
 *
 *   bun run server/scripts/judge-gate.ts <base-ref> [<head-ref>, default HEAD]
 *
 * prints what is wrong, and exits 1 when anything is.
 */
const FILE = "server/src/prompt.ts";
const START = "export const SYSTEM_PROMPT = `";

/** At most this many of the prompt's lines may go, and this many come: one rule's worth, not a rewrite. */
export const MAX_REMOVED = 5;
export const MAX_ADDED = 15;

/** Lines of `a` that `b` lacks, counted as a multiset. */
function missing(a: string[], b: string[]): number {
  const left = new Map<string, number>();
  for (const l of b) left.set(l, (left.get(l) ?? 0) + 1);
  let n = 0;
  for (const l of a) {
    const k = left.get(l) ?? 0;
    if (k) left.set(l, k - 1);
    else n++;
  }
  return n;
}

/**
 * SYSTEM_PROMPT's body and the file around it, or null when the file has no
 * plain template the gate can read. The prompt holds escaped backticks
 * (\`restrictions\`), so the end is the first backtick that is not escaped.
 */
export function split(file: string): { prompt: string; rest: string } | null {
  const at = file.indexOf(START);
  if (at < 0 || file.indexOf(START, at + 1) >= 0) return null;
  const from = at + START.length;
  for (let i = from; i < file.length; i++) {
    if (file[i] === "\\") {
      // Only \` and \\: \u, \x or \1 do not even parse, and \d silently loses its backslash.
      if (file[i + 1] !== "`" && file[i + 1] !== "\\") return null;
      i++;
      continue;
    }
    if (file[i] === "`") {
      if (file.slice(i, i + 2) !== "`;") return null;
      return { prompt: file.slice(from, i), rest: file.slice(0, from) + "PROMPT" + file.slice(i) };
    }
  }
  return null;
}

export function problems(changed: string[], before: string, after: string): string[] {
  const out: string[] = [];
  const others = changed.filter((f) => f !== FILE);
  if (others.length) out.push(`only ${FILE} may change, not ${others.join(", ")}`);
  if (!changed.includes(FILE)) return [...out, `${FILE} is unchanged`];
  const [b, a] = [split(before), split(after)];
  if (!b) return [...out, `main's ${FILE} has no SYSTEM_PROMPT the gate can read`];
  if (!a) return [...out, "SYSTEM_PROMPT is gone, doubled, or not a plain template (escapes: only \\` and \\\\)"];
  if (a.rest !== b.rest) out.push(`something besides SYSTEM_PROMPT's text changed in ${FILE}`);
  if (a.prompt === b.prompt) out.push("SYSTEM_PROMPT is unchanged");
  if (a.prompt.includes("${")) out.push("SYSTEM_PROMPT may not interpolate");
  const [bl, al] = [b.prompt.split("\n"), a.prompt.split("\n")];
  const removed = missing(bl, al);
  const added = missing(al, bl);
  if (removed > MAX_REMOVED || added > MAX_ADDED) {
    out.push(`too large a change: ${removed} lines removed, ${added} added (at most ${MAX_REMOVED} and ${MAX_ADDED})`);
  }
  return out;
}

if (import.meta.main) {
  const [base, head = "HEAD"] = process.argv.slice(2);
  if (!base) {
    console.error("usage: bun run server/scripts/judge-gate.ts <base-ref> [<head-ref>]");
    process.exit(2);
  }
  const git = (...args: string[]) => {
    const p = Bun.spawnSync(["git", ...args]);
    if (!p.success) throw new Error(`git ${args.join(" ")}: ${p.stderr}`);
    return p.stdout.toString();
  };
  const changed = git("diff", "--name-only", `${base}...${head}`).split("\n").filter(Boolean);
  const found = problems(changed, git("show", `${base}:${FILE}`), changed.includes(FILE) ? git("show", `${head}:${FILE}`) : "");
  for (const p of found) console.log(p);
  process.exit(found.length ? 1 : 0);
}
