import type { FacebookGroupPost } from "./types";

/**
 * Reads a public Facebook group's newest posts with the facebook-groups CLI
 * (https://github.com/hoaj/facebook-groups-plugin): Google Chrome, signed out,
 * through the residential proxy in SITE_CLI_PROXY. Since CLI 0.2.0 a reading
 * goes on past Facebook's sign-in wall, page by page, back to `--since` (at most
 * LIMIT posts), and says in `reachedSince` whether it got there. Posts come
 * newest first, in the Apify facebook-groups-scraper item's shape that the rest
 * of boligher reads.
 *
 * Dockerfile.worker installs the CLI and Chrome; run locally with
 * FACEBOOK_GROUPS_BIN pointing at a downloaded binary.
 */
const BIN = process.env.FACEBOOK_GROUPS_BIN ?? "facebook-groups";

/** The CLI gives up on its own after about two minutes; this is for a hung Chrome. */
const READ_TIMEOUT_MS = 4 * 60_000;

/** The CLI's exit codes for Drift and for a network failure, Facebook's sign-in wall included. */
const EXIT_DRIFT = 3;
const EXIT_NETWORK = 5;

/**
 * Fewer posts than this, in a reading that did not reach back to --since, is a
 * reading that did not finish. On Railway 2 of about 60 readings came back with
 * one post (2026-12-07), which moved the watermark past posts never seen. A
 * reading that reached --since is whole, even with no post: a quiet group.
 */
const MIN_POSTS = 3;

/** At most this many posts a reading: the CLI's own cap, about 20 pages past the wall. */
const LIMIT = 100;

export type Reading = { posts: FacebookGroupPost[]; reachedSince: boolean | null };

export type Cli = (args: string[]) => Promise<{ exitCode: number; stdout: string; stderr: string }>;

/**
 * The group's newest posts. One more reading, which leaves from a fresh
 * address of the rotating proxy, follows a reading that:
 * - failed on the network (exit 5: Facebook's sign-in wall for a busy address,
 *   a proxy hiccup),
 * - was Drift (exit 3): Facebook now and then serves a group page without its
 *   posts, and real Drift fails the second reading too,
 * - or stopped short of --since below LIMIT posts (see `whole`); the better
 *   reading is kept: one that reached --since, else the longer.
 * Bad input and bugs would fail the same way twice, so they throw at once,
 * with the CLI's own message.
 */
export async function readGroup(groupUrl: string, since: Date, cli: Cli = runCli): Promise<Reading> {
  let failure = "";
  let best: Reading | null = null;
  const args = ["post", "list", "--group", groupUrl, "--since", since.toISOString(), "--limit", String(LIMIT)];
  for (let attempt = 1; attempt <= 2; attempt++) {
    const { exitCode, stdout, stderr } = await cli(args);
    // What the reading cost on the Webshare plan, which is sized by it (CADENCE.md).
    const traffic = stderr.match(/proxy traffic: (\d+) KB/)?.[1];
    if (traffic) console.log(`        ${traffic} KB proxy traffic`);
    const out = parseJson(stdout) as
      | { posts?: FacebookGroupPost[]; reachedSince?: boolean | null; error?: { kind?: string; blocked?: string; message?: string } }
      | null;
    if (exitCode === 0 && Array.isArray(out?.posts)) {
      const reading = { posts: out.posts, reachedSince: out.reachedSince ?? null };
      if (!best || better(reading, best)) best = reading;
      if (whole(best)) return best;
      failure = reading.reachedSince === false ? `stopped short of --since at ${out.posts.length} posts` : `only ${out.posts.length} posts`;
    } else {
      const error = out?.error;
      failure = error
        ? `${error.kind}${error.blocked ? ` (${error.blocked})` : ""}: ${error.message}`
        : `exit ${exitCode}: ${stderr.trim().slice(-300)}`;
      if (exitCode !== EXIT_NETWORK && exitCode !== EXIT_DRIFT) break;
    }
    console.warn(`[fetch] ${groupUrl} reading ${attempt} failed, ${failure.slice(0, 120)}`);
  }
  if (best) return best;
  throw new Error(`facebook-groups ${failure}`);
}

/**
 * A reading that needs no second one: it reached --since, or it hit LIMIT (a
 * second would stop there too). One that stopped short of --since below LIMIT
 * (Facebook stopped answering the pages past the wall) may get the rest from a
 * fresh address. Without reachedSince (an older CLI), MIN_POSTS decides.
 */
function whole(r: Reading): boolean {
  if (r.reachedSince === true || r.posts.length >= LIMIT) return true;
  return r.reachedSince === null && r.posts.length >= MIN_POSTS;
}

/** A reading that reached --since beats one that did not; else the longer one. */
function better(a: Reading, b: Reading): boolean {
  if ((a.reachedSince === true) !== (b.reachedSince === true)) return a.reachedSince === true;
  return a.posts.length > b.posts.length;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function runCli(args: string[]): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn([BIN, ...args], {
    // Never wait for a person: a CLI that needs one fails at once instead.
    env: { ...process.env, SITE_CLI_NONINTERACTIVE: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const timer = setTimeout(() => proc.kill("SIGKILL"), READ_TIMEOUT_MS);
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { exitCode, stdout, stderr };
  } finally {
    clearTimeout(timer);
  }
}
