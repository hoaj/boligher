import type { FacebookGroupPost } from "./types";

/**
 * Reads a public Facebook group's newest posts with the facebook-groups CLI
 * (https://github.com/hoaj/facebook-groups-plugin): Google Chrome, signed out,
 * through the residential proxy in SITE_CLI_PROXY. One reading returns what a
 * signed-out visitor sees before Facebook's sign-in wall, 7 to 16 posts newest
 * first (measured on all ten groups, 2026-12-06), in the Apify
 * facebook-groups-scraper item's shape that the rest of boligher reads.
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
 * Fewer posts than this is a reading that did not finish: every group shows a
 * signed-out visitor 7 or more. On Railway 2 of about 60 readings came back
 * with one post (2026-12-07), which moved the watermark past posts never seen.
 */
const MIN_POSTS = 3;

export type Cli = (args: string[]) => Promise<{ exitCode: number; stdout: string; stderr: string }>;

/**
 * The group's newest posts. One more reading, which leaves from a fresh
 * address of the rotating proxy, follows a reading that:
 * - failed on the network (exit 5: Facebook's sign-in wall for a busy address,
 *   a proxy hiccup),
 * - was Drift (exit 3): Facebook now and then serves a group page without its
 *   posts, and real Drift fails the second reading too,
 * - or came back short (under MIN_POSTS); the longer reading is kept.
 * Bad input and bugs would fail the same way twice, so they throw at once,
 * with the CLI's own message.
 */
export async function readGroup(groupUrl: string, cli: Cli = runCli): Promise<FacebookGroupPost[]> {
  let failure = "";
  let best: FacebookGroupPost[] | null = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const { exitCode, stdout, stderr } = await cli(["post", "list", "--group", groupUrl]);
    // What the reading cost on the Webshare plan, which is sized by it (CADENCE.md).
    const traffic = stderr.match(/proxy traffic: (\d+) KB/)?.[1];
    if (traffic) console.log(`        ${traffic} KB proxy traffic`);
    const out = parseJson(stdout) as { posts?: FacebookGroupPost[]; error?: { kind?: string; blocked?: string; message?: string } } | null;
    if (exitCode === 0 && Array.isArray(out?.posts)) {
      if (!best || out.posts.length > best.length) best = out.posts;
      if (best.length >= MIN_POSTS) return best;
      failure = `only ${out.posts.length} posts`;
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
