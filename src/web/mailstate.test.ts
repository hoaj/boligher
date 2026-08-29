import { expect, test } from "bun:test";

/**
 * The paywall is one column, `users.mail_paid_until`, and the front page reads
 * it through two predicates. Everything they decide is a sentence about money
 * the reader is about to believe: what the strimmel over the gemte søgninger
 * says, and what the line under "Gem denne søgning" promises. A wrong branch
 * here is not a broken page — it is a promise of mail to an account the digest
 * skips, and that is the one failure the discretion about the price cannot
 * afford.
 *
 * The two predicates are lifted OUT of public/index.html and run, never copied:
 * a copy stays green while the page lies, which is how the account that paid
 * and then lapsed went unnoticed the first time.
 */

type Me = { paying: boolean; mailPaidUntil: string | null } | null;

async function readState() {
  const source = await Bun.file(`${import.meta.dir}/../../public/index.html`).text();
  const grab = (name: string) => {
    const at = source.indexOf(`const ${name} = `);
    if (at < 0) throw new Error(`${name} is gone from public/index.html`);
    return source.slice(at, source.indexOf(";\n", at) + 1);
  };
  const build = new Function(
    "shortDate",
    `let me = null;
     ${grab("mailPaused")}
     ${grab("mailTrialUntil")}
     return (u) => { me = u; return { paused: mailPaused(), until: mailTrialUntil() }; };`,
  );
  // shortDate is the page's own; here the date only has to be recognisable.
  return build((value: string) => `«${value}»`) as (me: Me) => { paused: boolean; until: string | null };
}

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString();

test("the four states each get one surface, and only the trial states a date", async () => {
  const read = await readState();
  /** The board's table, one row per state: the strimmel, and the line under Gem. */
  const surfaces = (me: Me) => {
    const { paused, until } = read(me);
    return {
      strip: paused ? "ochre" : until ? `neutral ${until}` : "none",
      note: paused ? "saveMailPausedNote" : until ? `saveMailUntilNote ${until}` : "saveMailNote",
    };
  };

  // Prøveperiode: the date is ahead and nobody is paying for it yet.
  const trial = day(9);
  expect(surfaces({ paying: false, mailPaidUntil: trial })).toEqual({
    strip: `neutral «${trial}»`,
    note: `saveMailUntilNote «${trial}»`,
  });

  // Betaler: the date is next month's invoice, not an expiry. It is never shown.
  expect(surfaces({ paying: true, mailPaidUntil: day(23) })).toEqual({
    strip: "none",
    note: "saveMailNote",
  });

  // På pause. A subscription that lapsed or was cancelled lands here too: the
  // digest gates on the date alone, so the customer id may not change the answer.
  for (const paying of [false, true]) {
    expect(surfaces({ paying, mailPaidUntil: day(-1) })).toEqual({
      strip: "ochre",
      note: "saveMailPausedNote",
    });
  }

  // Intet lovet endnu, and logged out: nothing promised, so nothing said.
  for (const me of [{ paying: false, mailPaidUntil: null }, null]) {
    expect(surfaces(me)).toEqual({ strip: "none", note: "saveMailNote" });
  }
});

/**
 * The account page reads the SAME column through its own two predicates, and
 * that is where the first fix missed: `paused()` asked "and nobody is paying",
 * so an account that had subscribed and then lapsed fell out of every state and
 * kept a green "Mail med det samme" on every saved search while the digest had
 * already stopped writing to it. Two pages, one question, one answer.
 */
async function readAccountState() {
  const source = await Bun.file(`${import.meta.dir}/../../public/konto.html`).text();
  const grab = (name: string) => {
    const at = source.indexOf(`const ${name} = `);
    if (at < 0) throw new Error(`${name} is gone from public/konto.html`);
    return source.slice(at, source.indexOf(";\n", at) + 1);
  };
  const build = new Function(
    "shortDate",
    `${grab("paused")}
     ${grab("trialUntil")}
     return (u) => ({ paused: paused(u), until: trialUntil(u) });`,
  );
  return build((value: string) => `«${value}»`) as (
    user: { paying: boolean; mailPaidUntil: string | null },
  ) => { paused: boolean; until: string | null };
}

test("the account page answers the same four states the front page does", async () => {
  const read = await readAccountState();
  /** The foot on a saved card with its bell on, and the pill on the mail row. */
  const surfaces = (user: { paying: boolean; mailPaidUntil: string | null }) => {
    const { paused, until } = read(user);
    return {
      foot: paused ? "ochre pause" : until ? `grøn til «${until.slice(1, -1)}»` : "grøn",
      pill: paused ? "Mail sat på pause" : user.paying ? "Aktivt" : "ingen",
    };
  };

  const trial = day(9);
  expect(surfaces({ paying: false, mailPaidUntil: trial })).toEqual({
    foot: `grøn til «${trial}»`,
    pill: "ingen",
  });

  // Betaler: a date exists, but it is next month's invoice and is never shown.
  expect(surfaces({ paying: true, mailPaidUntil: day(23) })).toEqual({
    foot: "grøn",
    pill: "Aktivt",
  });

  // The regression this file exists for: a lapsed subscriber is paused, and the
  // pill must say so rather than "Aktivt" — the customer id outlives the
  // subscription, so it can never be what decides.
  for (const paying of [false, true]) {
    expect(surfaces({ paying, mailPaidUntil: day(-1) })).toEqual({
      foot: "ochre pause",
      pill: "Mail sat på pause",
    });
  }

  // Nothing promised yet: the row is the plain door, the foot the plain green.
  expect(surfaces({ paying: false, mailPaidUntil: null })).toEqual({
    foot: "grøn",
    pill: "ingen",
  });
});

test("both pages answer the same question the same way", async () => {
  const front = await readState();
  const account = await readAccountState();
  for (const paying of [false, true]) {
    for (const offset of [-30, -1, 1, 30]) {
      const me = { paying, mailPaidUntil: day(offset) };
      expect(account(me).paused).toBe(front(me).paused);
    }
    expect(account({ paying, mailPaidUntil: null }).paused).toBe(
      front({ paying, mailPaidUntil: null }).paused,
    );
  }
});
