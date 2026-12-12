import { expect, spyOn, test } from "bun:test";
import { readGroup, type Cli } from "./facebook-groups";

const since = new Date("2026-12-06T19:00:00.000Z");
const seven = Array.from({ length: 7 }, (_, i) => ({ legacyId: String(i), time: "2026-12-06T20:00:00.000Z", text: "Værelse" }));
const ok = JSON.stringify({ posts: seven, reachedSince: true });
const wall = JSON.stringify({ error: { kind: "network", blocked: "sign-in-wall", message: "Facebook showed its sign-in page" } });
const drift = JSON.stringify({ error: { kind: "drift", message: "the group's page carries no posts" } });

/** A fake CLI answering each call with the next of `answers`, and recording the calls. */
function fake(...answers: Array<[number, string]>) {
  const calls: string[][] = [];
  const cli: Cli = async (args) => {
    calls.push(args);
    const [exitCode, stdout] = answers[calls.length - 1]!;
    return { exitCode, stdout, stderr: "" };
  };
  return { cli, calls };
}

test("reads the group back to --since, at most 100 posts, and returns the reading", async () => {
  const { cli, calls } = fake([0, ok]);
  expect(await readGroup("https://www.facebook.com/groups/1", since, cli)).toEqual({ posts: seven, reachedSince: true });
  expect(calls).toEqual([["post", "list", "--group", "https://www.facebook.com/groups/1", "--since", "2026-12-06T19:00:00.000Z", "--limit", "100"]]);
});

test("a sign-in wall gets one more reading, from a fresh proxy address", async () => {
  const { cli, calls } = fake([5, wall], [0, ok]);
  expect((await readGroup("g", since, cli)).posts.length).toBe(7);
  expect(calls.length).toBe(2);
});

test("two network failures fail the group with the CLI's own message", async () => {
  const { cli } = fake([5, wall], [5, wall]);
  await expect(readGroup("g", since, cli)).rejects.toThrow("facebook-groups network (sign-in-wall): Facebook showed its sign-in page");
});

test("Drift gets one more reading: Facebook now and then serves a page without its posts", async () => {
  const { cli, calls } = fake([3, drift], [0, ok]);
  expect((await readGroup("g", since, cli)).posts.length).toBe(7);
  expect(calls.length).toBe(2);
});

test("Drift twice fails the group with the CLI's message", async () => {
  const { cli } = fake([3, drift], [3, drift]);
  await expect(readGroup("g", since, cli)).rejects.toThrow("facebook-groups drift: the group's page carries no posts");
});

test("bad input fails at once: a second reading would fail the same way", async () => {
  const { cli, calls } = fake([2, JSON.stringify({ error: { kind: "input", message: "--group is no Facebook group" } })], [0, ok]);
  await expect(readGroup("g", since, cli)).rejects.toThrow("facebook-groups input: --group is no Facebook group");
  expect(calls.length).toBe(1);
});

const posts = (n: number, reachedSince: boolean | null = false) =>
  JSON.stringify({ posts: Array.from({ length: n }, (_, i) => ({ legacyId: String(i) })), reachedSince });

test("a quiet group, no new post but the reading reached --since, is whole: no second reading", async () => {
  const { cli, calls } = fake([0, posts(0, true)]);
  expect(await readGroup("g", since, cli)).toEqual({ posts: [], reachedSince: true });
  expect(calls.length).toBe(1);
});

test("a short reading that did not reach --since gets one more, and the better one is kept", async () => {
  const { cli, calls } = fake([0, posts(1)], [0, posts(7)]);
  expect((await readGroup("g", since, cli)).posts.length).toBe(7);
  expect(calls.length).toBe(2);
  expect((await readGroup("g", since, fake([0, posts(1)], [0, posts(0, true)]).cli)).reachedSince).toBe(true);
});

test("a reading that stopped short of --since gets one more however many posts it has, unless it hit the cap", async () => {
  const { cli, calls } = fake([0, posts(11, false)], [0, posts(15, true)]);
  expect(await readGroup("g", since, cli)).toMatchObject({ reachedSince: true });
  expect(calls.length).toBe(2);
  const capped = fake([0, posts(100, false)]);
  expect((await readGroup("g", since, capped.cli)).posts.length).toBe(100);
  expect(capped.calls.length).toBe(1);
});

test("two short readings keep the longer, and a short one beats a failed retry", async () => {
  expect((await readGroup("g", since, fake([0, posts(2)], [0, posts(1)]).cli)).posts.length).toBe(2);
  expect((await readGroup("g", since, fake([0, posts(1)], [5, wall]).cli)).posts.length).toBe(1);
});

test("logs each reading's proxy traffic from the CLI's note", async () => {
  const log = spyOn(console, "log").mockImplementation(() => {});
  const cli: Cli = async () => ({ exitCode: 0, stdout: ok, stderr: "· the page got 3 answers to collect\n· proxy traffic: 512 KB\n" });
  await readGroup("g", since, cli);
  expect(log.mock.calls.map((c) => String(c[0]))).toContain("        512 KB proxy traffic");
  log.mockRestore();
});
