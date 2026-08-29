import { expect, test } from "bun:test";
import { listingOg, ogListing, OG_BLOCK } from "./og";

/**
 * The share card a crawler reads. Everything here fails silently in
 * production — a wrong tag still renders a page, and a regex that stops
 * matching just serves the front page's card again — so the marker match
 * against the real file is the important one.
 */

const room = {
  record_type: "room_offer",
  title: "Hej",
  neighborhood: "Nørrebro",
  room_sqm: 14,
  home_sqm: 84,
  excerpt: "Vi er tre der bor i en dejlig 4-værelses på Jagtvej.",
  images: [{ hash: "abc123", width: 1440, height: 1080 }],
  derived: { title: "Lyst værelse på Nørrebro", rent_all_in_dkk: 5800 },
};

const tagOf = (html: string, property: string) =>
  html.match(new RegExp(`<meta property="${property}" content="([^"]*)">`))?.[1] ?? null;

test("the markers in public/opslag.html are the ones the regex looks for", async () => {
  const shell = await Bun.file(`${import.meta.dir}/../../public/opslag.html`).text();
  expect(OG_BLOCK.test(shell)).toBe(true);
  // And the replacement is a whole swap, not an addition: exactly one
  // og:title survives, or a crawler picks between two.
  const swapped = shell.replace(OG_BLOCK, listingOg(room, "1"));
  expect(swapped.match(/property="og:title"/g)).toHaveLength(1);
  expect(swapped.match(/<title>/g)).toHaveLength(1);
  expect(swapped).not.toContain("Lejemål i København og omegn");
});

test("the repaired title wins over the model's own", () => {
  const html = listingOg(room, "1");
  expect(tagOf(html, "og:title")).toBe("Lyst værelse på Nørrebro");
  expect(html).toContain("<title>Lyst værelse på Nørrebro · boligher</title>");
});

test("a room offer's size is its room, never the whole home", () => {
  expect(tagOf(listingOg(room, "1"), "og:description")).toBe("5.800 kr. · 14 kvm · Nørrebro");
  const home = { ...room, record_type: "home_offer", room_sqm: null };
  expect(tagOf(listingOg(home, "1"), "og:description")).toContain("84 kvm");
});

test("the first photo is the card, at its own dimensions", () => {
  const html = listingOg(room, "1");
  expect(tagOf(html, "og:image")).toBe("https://boligher.dk/img/abc123");
  expect(tagOf(html, "og:image:width")).toBe("1440");
  expect(tagOf(html, "og:image:height")).toBe("1080");
});

test("no photo falls back to the site banner and its real 1200x630", () => {
  const html = listingOg({ ...room, images: [] }, "1");
  expect(tagOf(html, "og:image")).toBe("https://boligher.dk/og.png?v=2");
  expect(tagOf(html, "og:image:width")).toBe("1200");
});

test("a photo with no stored dimensions states none rather than guessing", () => {
  const html = listingOg({ ...room, images: [{ hash: "abc123" }] }, "1");
  expect(tagOf(html, "og:image")).toBe("https://boligher.dk/img/abc123");
  expect(tagOf(html, "og:image:width")).toBeNull();
  expect(tagOf(html, "og:image:height")).toBeNull();
});

test("a listing that states no figure falls back to its own words", () => {
  const bare = { ...room, neighborhood: null, room_sqm: null, home_sqm: null, derived: {} };
  expect(tagOf(listingOg(bare, "1"), "og:description")).toBe(
    "Vi er tre der bor i en dejlig 4-værelses på Jagtvej.",
  );
});

test("a landlord's quotation marks cannot end the attribute", () => {
  const html = listingOg({ ...room, derived: { title: 'Værelse "med" udsigt' } }, "1");
  expect(html).toContain('content="Værelse &quot;med&quot; udsigt"');
  expect(tagOf(html, "og:title")).toBe("Værelse &quot;med&quot; udsigt");
});

test("the id is escaped into og:url", () => {
  expect(tagOf(listingOg(room, "a b/c"), "og:url")).toBe("https://boligher.dk/opslag/a%20b%2Fc");
});

/**
 * The lid. Every case here is a page that must still render — the card is the
 * thing allowed to degrade, never the shell around it.
 */

test("a lookup that answers is passed straight through", async () => {
  expect(await ogListing("1", async () => ({ id: "1" }))).toEqual({ id: "1" });
});

test("a lookup slower than the lid gives up rather than holding the page", async () => {
  const slow = () => new Promise<{ id: string }>((resolve) => setTimeout(resolve, 5_000));
  const started = performance.now();
  expect(await ogListing("1", slow, 30)).toBeNull();
  expect(performance.now() - started).toBeLessThan(1_000);
});

test("a lookup that throws serves the generic card, not a 500", async () => {
  const dead = async () => {
    throw new Error("Idle timeout reached after 20s");
  };
  expect(await ogListing("1", dead)).toBeNull();
});

test("no id is no lookup at all", async () => {
  let called = false;
  await ogListing("", async () => {
    called = true;
    return null;
  });
  expect(called).toBe(false);
});
