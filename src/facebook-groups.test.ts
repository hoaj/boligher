import { expect, test } from "bun:test";
import { readGroup, type Cli } from "./facebook-groups";

const ok = JSON.stringify({ posts: [{ legacyId: "1", time: "2026-12-06T20:00:00.000Z", text: "Værelse" }] });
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

test("reads the group with post list and returns its posts", async () => {
  const { cli, calls } = fake([0, ok]);
  expect(await readGroup("https://www.facebook.com/groups/1", cli)).toEqual([{ legacyId: "1", time: "2026-12-06T20:00:00.000Z", text: "Værelse" }]);
  expect(calls).toEqual([["post", "list", "--group", "https://www.facebook.com/groups/1"]]);
});

test("a sign-in wall gets one more reading, from a fresh proxy address", async () => {
  const { cli, calls } = fake([5, wall], [0, ok]);
  expect((await readGroup("g", cli)).length).toBe(1);
  expect(calls.length).toBe(2);
});

test("two network failures fail the group with the CLI's own message", async () => {
  const { cli } = fake([5, wall], [5, wall]);
  await expect(readGroup("g", cli)).rejects.toThrow("facebook-groups network (sign-in-wall): Facebook showed its sign-in page");
});

test("Drift fails at once: a second reading would fail the same way", async () => {
  const { cli, calls } = fake([3, drift], [0, ok]);
  await expect(readGroup("g", cli)).rejects.toThrow("facebook-groups drift: the group's page carries no posts");
  expect(calls.length).toBe(1);
});
