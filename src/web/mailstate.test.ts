import { expect, test } from "bun:test";

/**
 * The paywall is one column, `users.mail_paid_until`, and the front page reads
 * it through two predicates: mailPaused() — the date has passed — and
 * mailLocked() — the paywall is on and the date does not reach today. What
 * they decide is a sentence about money the reader is about to believe: the
 * strimmel over the gemte søgninger, and the line under the mail tick. A wrong
 * branch is not a broken page — it is a promise of mail to an account the
 * digest skips, or a price shown to someone who has paid it.
 *
 * The predicates are lifted OUT of public/index.html and run, never copied:
 * a copy stays green while the page lies, which is how the account that paid
 * and then lapsed went unnoticed the first time.
 */

type Me = { paying: boolean; mailPaidUntil: string | null; paywall: boolean } | null;

async function readState() {
  const source = await Bun.file(`${import.meta.dir}/../../public/index.html`).text();
  const grab = (name: string) => {
    const at = source.indexOf(`const ${name} = `);
    if (at < 0) throw new Error(`${name} is gone from public/index.html`);
    return source.slice(at, source.indexOf(";\n", at) + 1);
  };
  const build = new Function(
    `let me = null;
     ${grab("mailPaused")}
     ${grab("mailLocked")}
     return (u) => { me = u; return { paused: mailPaused(), locked: mailLocked() }; };`,
  );
  return build() as (me: Me) => { paused: boolean; locked: boolean };
}

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString();

test("three states, and the pause outranks the lock", async () => {
  const read = await readState();
  /** The strimmel, and the line under the tick — mailStrip() and mailNote(). */
  const surfaces = (me: Me) => {
    const { paused, locked } = read(me);
    return {
      strip: paused ? "ochre" : "none",
      note: paused ? "saveMailPausedNote" : locked ? "teaser" : "saveMailNote",
    };
  };

  // Never paid, paywall on: the tick stays off and the teaser names the price.
  expect(surfaces({ paying: false, mailPaidUntil: null, paywall: true })).toEqual({
    strip: "none",
    note: "teaser",
  });

  // Betaler: the date is next month's invoice, not an expiry. Nothing locked.
  expect(surfaces({ paying: true, mailPaidUntil: day(23), paywall: true })).toEqual({
    strip: "none",
    note: "saveMailNote",
  });

  // Lapsed: paused AND locked, and the pause is what is said — the reader
  // knows the price and needs the way back. The customer id may not change
  // the answer: the digest gates on the date alone.
  for (const paying of [false, true]) {
    expect(surfaces({ paying, mailPaidUntil: day(-1), paywall: true })).toEqual({
      strip: "ochre",
      note: "saveMailPausedNote",
    });
  }

  // Paywall off — local development, a container without Stripe: the bell is
  // free and nothing is promised beyond the ordinary.
  expect(surfaces({ paying: false, mailPaidUntil: null, paywall: false })).toEqual({
    strip: "none",
    note: "saveMailNote",
  });

  // Logged out: nothing to lock, nothing to pause; login is the answer.
  expect(surfaces(null)).toEqual({ strip: "none", note: "saveMailNote" });
});

/**
 * The account page reads the SAME column through its own predicate, and that
 * is where the first fix missed: `paused()` asked "and nobody is paying", so
 * an account that had subscribed and then lapsed fell out of every state and
 * kept a green "Mail med det samme" on every saved search while the digest had
 * already stopped writing to it. Two pages, one question, one answer.
 */
async function readAccountState() {
  const source = await Bun.file(`${import.meta.dir}/../../public/konto.html`).text();
  const at = source.indexOf("const paused = ");
  if (at < 0) throw new Error("paused is gone from public/konto.html");
  const build = new Function(`${source.slice(at, source.indexOf(";\n", at) + 1)} return paused;`);
  return build() as (user: { paying: boolean; mailPaidUntil: string | null }) => boolean;
}

test("the account page's pause is the front page's pause", async () => {
  const paused = await readAccountState();
  for (const paying of [false, true]) {
    expect(paused({ paying, mailPaidUntil: day(-1) })).toBe(true);
    expect(paused({ paying, mailPaidUntil: day(23) })).toBe(false);
    expect(paused({ paying, mailPaidUntil: null })).toBe(false);
  }
});
