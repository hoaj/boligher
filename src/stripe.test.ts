import { expect, test } from "bun:test";
import { verifySignature } from "./stripe";

/**
 * The signature is the whole authentication on /api/stripe/webhook: the route
 * sits above the same-origin guard, and the body it believes decides whether
 * someone's mail is paid for. Four ways to get that wrong, all silent in a
 * manual test with a real Stripe event, all fatal.
 */

const SECRET = "whsec_test_deadbeef";

function sign(payload: string, secret: string, timestamp: number): string {
  const v1 = new Bun.CryptoHasher("sha256", secret).update(`${timestamp}.${payload}`).digest("hex");
  return `t=${timestamp},v1=${v1}`;
}

const now = () => Math.floor(Date.now() / 1000);

test("a signature made with the secret verifies, and one made with another does not", () => {
  const body = '{"type":"invoice.paid"}';
  const stamp = now();
  expect(verifySignature(body, sign(body, SECRET, stamp), SECRET)).toBe(true);
  expect(verifySignature(body, sign(body, "whsec_someone_else", stamp), SECRET)).toBe(false);
});

test("the signature covers the body, so a changed body fails", () => {
  const stamp = now();
  const header = sign('{"amount":5000}', SECRET, stamp);
  expect(verifySignature('{"amount":500000}', header, SECRET)).toBe(false);
});

test("a captured request cannot be replayed once the window has passed", () => {
  const body = '{"type":"checkout.session.completed"}';
  const old = now() - 3600;
  // The signature itself is perfectly valid; only its age is not.
  expect(verifySignature(body, sign(body, SECRET, old), SECRET)).toBe(false);
  expect(verifySignature(body, sign(body, SECRET, old), SECRET, 7200)).toBe(true);
});

test("a header with two v1 signatures passes on either, and garbage never does", () => {
  const body = "{}";
  const stamp = now();
  const good = sign(body, SECRET, stamp).split("v1=")[1]!;
  // Stripe sends two while a secret is being rolled; matching one is a pass.
  expect(verifySignature(body, `t=${stamp},v1=00ff,v1=${good}`, SECRET)).toBe(true);
  expect(verifySignature(body, `t=${stamp},v1=00ff`, SECRET)).toBe(false);
  expect(verifySignature(body, null, SECRET)).toBe(false);
  expect(verifySignature(body, "", SECRET)).toBe(false);
  expect(verifySignature(body, `v1=${good}`, SECRET)).toBe(false);
  expect(verifySignature(body, `t=nonsense,v1=${good}`, SECRET)).toBe(false);
});
