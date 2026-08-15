import { expect, test } from "bun:test";

// auth.ts pulls in the pool, which exits the process without a DATABASE_URL.
// Nothing under test here touches Postgres, so a dummy URL keeps it a unit test.
process.env.DATABASE_URL ??= "postgresql://unused/unused";
const { PASSWORD_BUSY, hashPassword, verifyPassword } = await import("./auth");
const { tooManyAttempts } = await import("./runner");

/**
 * Three failures that are silent in a manual login test and expensive in
 * production: a verify that says yes to the wrong password, a stored hash the
 * verifier throws on instead of rejecting, and — the nasty one — a concurrency
 * slot that is taken but never given back, which turns every login into a 429
 * from the first burst of traffic onwards until the container restarts.
 */

test("a password verifies against its own hash and nothing else", async () => {
  const hash = await hashPassword("korrekt hestebatteri hæfteklamme");
  expect(await verifyPassword("korrekt hestebatteri hæfteklamme", hash)).toBe(true);
  expect(await verifyPassword("Korrekt hestebatteri hæfteklamme", hash)).toBe(false);
  expect(await verifyPassword("", hash)).toBe(false);
});

test("hashing uses argon2id at OWASP's 19 MB, not Bun's 64 MB default", async () => {
  // 64 MiB per call is what makes an unauthenticated login route a memory DoS.
  expect(await hashPassword("hunter2hunter2")).toStartWith("$argon2id$v=19$m=19456,t=2,p=1$");
});

test("a hash from somewhere else is rejected, not thrown on", async () => {
  // A row written by a future algorithm change, or a truncated column.
  expect(await verifyPassword("hunter2hunter2", "not-a-phc-string")).toBe(false);
});

test("the guessing brake counts, expires, and survives a flood of invented keys", () => {
  const WINDOW = 60_000;
  for (let i = 0; i < 10; i++) expect(tooManyAttempts("login:offer@boligher.dk", 10, WINDOW)).toBe(false);
  expect(tooManyAttempts("login:offer@boligher.dk", 10, WINDOW)).toBe(true);

  // An unrelated address is untouched by someone else's lockout.
  expect(tooManyAttempts("login:anden@boligher.dk", 10, WINDOW)).toBe(false);

  // The eviction guard used to clear() the whole map, which handed anyone who
  // could invent 5.000 keys a free reset of the counter guarding a real account.
  for (let i = 0; i < 6_000; i++) tooManyAttempts(`login:flood${i}@boligher.dk`, 10, WINDOW);
  expect(tooManyAttempts("login:offer@boligher.dk", 10, WINDOW)).toBe(true);

  // A window that has passed starts over.
  expect(tooManyAttempts("login:kort@boligher.dk", 1, 1)).toBe(false);
  Bun.sleepSync(5);
  expect(tooManyAttempts("login:kort@boligher.dk", 1, 1)).toBe(false);
});

test("the concurrency gate refuses over its limit and releases every slot again", async () => {
  const burst = await Promise.allSettled(
    Array.from({ length: 12 }, () => hashPassword("presset af mange på en gang")),
  );
  const refused = burst.filter((r) => r.status === "rejected");
  expect(refused.length).toBeGreaterThan(0);
  expect(burst.filter((r) => r.status === "fulfilled").length).toBeGreaterThan(0);
  for (const r of refused) expect((r as PromiseRejectedResult).reason).toBe(PASSWORD_BUSY);

  // The point of the test: the gate is empty again once the burst has settled.
  expect(await hashPassword("bagefter")).toStartWith("$argon2id$");
});
