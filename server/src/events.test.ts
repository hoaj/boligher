import { describe as group, expect, test } from "bun:test";
import { consentedId, countryOf, deviceOf, isBot, pageOf, parseEvent, sourceOf } from "./events";

const CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

group("parseEvent keeps only what the board allows", () => {
  test("an unknown event is refused, and so is a page we do not name", () => {
    expect(parseEvent({ n: "keystroke", p: "forside" }, CHROME)).toBeNull();
    expect(parseEvent({ n: "view", p: "admin" }, CHROME)).toBeNull();
  });

  test("a page cannot forge the server's own facebook event", () => {
    expect(parseEvent({ n: "facebook", p: "opslag", d: { id: "123" } }, CHROME)).toBeNull();
  });

  test("a bot is never logged, and an empty agent is a bot", () => {
    expect(parseEvent({ n: "view", p: "forside" }, "Googlebot/2.1 (+http://www.google.com/bot.html)")).toBeNull();
    expect(parseEvent({ n: "view", p: "forside" }, null)).toBeNull();
  });

  test("search carries whether there was text, never the text", () => {
    const row = parseEvent(
      { n: "search", p: "forside", v: "abcd1234", d: { q: true, text: "Mette 22 33 44 55", groups: ["rent", "neighborhood", "rent"], n: "1-9" } },
      CHROME,
    );
    expect(row?.props).toEqual({ q: true, groups: ["neighborhood", "rent"], n: "1-9" });
    expect(JSON.stringify(row)).not.toContain("Mette");
  });

  test("props outside an event's list are dropped, and malformed values with them", () => {
    const row = parseEvent({ n: "open", p: "forside", d: { id: "x'; DROP", pos: -3, sort: "newest", extra: 1 } }, CHROME);
    expect(row?.props).toEqual({ sort: "newest" });
  });

  test("a view id is kept only in the shape the page mints", () => {
    expect(parseEvent({ n: "view", p: "forside", v: "abcd1234" }, CHROME)?.viewId).toBe("abcd1234");
    expect(parseEvent({ n: "view", p: "forside", v: "user-42@example.com" }, CHROME)?.viewId).toBeNull();
  });
});

group("where a visit came from", () => {
  test("only the host survives, never the path or query", () => {
    const s = sourceOf("https://www.google.com/search?q=v%C3%A6relse+n%C3%B8rrebro", undefined);
    expect(s).toEqual({ source: "search", host: "www.google.com", from: null });
  });

  test("a step inside the site keeps the page it came from, not the address", () => {
    expect(sourceOf("https://boligher.dk/?rent=0-8000&q=mette", undefined)).toEqual({ source: "internal", host: null, from: "forside" });
    expect(sourceOf("https://boligher.dk/opslag/123", undefined).from).toBe("opslag");
  });

  test("the digest's tag wins over whatever the mail client sent", () => {
    expect(sourceOf("https://mail.google.com/", "mail").source).toBe("mail");
  });

  test("Facebook, chat apps, no referrer, and junk", () => {
    expect(sourceOf("https://l.facebook.com/", undefined).source).toBe("facebook");
    expect(sourceOf("https://www.messenger.com/", undefined).source).toBe("chat");
    expect(sourceOf("", undefined).source).toBe("direct");
    expect(sourceOf("not a url", undefined).source).toBe("direct");
    expect(sourceOf("https://example.org/", undefined).source).toBe("other");
  });

  test("a page view records its source; other events do not", () => {
    expect(parseEvent({ n: "view", p: "opslag", r: "https://boligher.dk/" }, CHROME)?.props).toEqual({ from: "forside" });
    expect(parseEvent({ n: "share", p: "opslag", r: "https://www.google.com/", d: { id: "1" } }, CHROME)?.source).toBeNull();
  });
});

test("device, bots and page keys", () => {
  expect(deviceOf(IPHONE)).toBe("mobile");
  expect(deviceOf(CHROME)).toBe("desktop");
  expect(isBot("facebookexternalhit/1.1")).toBe(true);
  expect(isBot(CHROME)).toBe(false);
  expect(pageOf("/vaerelser/noerrebro")).toBe("lejemaal");
  expect(pageOf("/admin/brugere")).toBe("");
});

group("the two numbers a yes allows (option B)", () => {
  const S = "a1b2c3d4e5f6a7b8c9d0e1f2";
  const U = "f0e1d2c3b4a5f6e7d8c9b0a1";

  test("a row carries them only in the shape track.js mints", () => {
    const row = parseEvent({ n: "view", p: "forside", v: "abcd1234abcd1234", s: S, u: U }, CHROME);
    expect(row?.visitId).toBe(S);
    expect(row?.visitorId).toBe(U);
    expect(consentedId("user@example.com")).toBeNull();
    expect(consentedId("short")).toBeNull();
  });

  test("without them a row is exactly what option A wrote", () => {
    const row = parseEvent({ n: "view", p: "forside", v: "abcd1234abcd1234" }, CHROME);
    expect(row?.visitId).toBeNull();
    expect(row?.visitorId).toBeNull();
  });

  test("the answer itself is an event, and only yes or no", () => {
    expect(parseEvent({ n: "consent", p: "forside", d: { ans: "yes" } }, CHROME)?.props).toEqual({ ans: "yes" });
    expect(parseEvent({ n: "consent", p: "forside", d: { ans: "maybe" } }, CHROME)?.props).toEqual({});
  });
});

group("where a visit came from, refined 2026-10-16", () => {
  test("any short ?fra= tag is a source of its own, and mail keeps its name", () => {
    expect(sourceOf("", "fb").source).toBe("fra:fb");
    expect(sourceOf("https://www.facebook.com/", "fb-gruppe").source).toBe("fra:fb-gruppe");
    expect(sourceOf("", "mail").source).toBe("mail");
    // Not a tag: too long, or carrying anything but a word.
    expect(sourceOf("", "mette@example.com").source).toBe("direct");
    expect(sourceOf("", "x".repeat(30)).source).toBe("direct");
  });

  test("a login round trip is not where anyone came from", () => {
    expect(sourceOf("https://accounts.google.com/", undefined).source).toBe("internal");
    expect(sourceOf("https://www.google.com/", undefined).source).toBe("search");
  });

  test("an Android app's package name is read for what the app is", () => {
    expect(sourceOf("android-app://org.telegram.messenger/", undefined).source).toBe("chat");
    expect(sourceOf("android-app://com.facebook.katana/", undefined).source).toBe("facebook");
    expect(sourceOf("android-app://com.example.unknown/", undefined).source).toBe("other");
  });
});

group("country and the consent bar, 2026-10-19", () => {
  test("only the two-letter code is kept, and only on a page view", () => {
    expect(parseEvent({ n: "view", p: "forside" }, CHROME, "DK")?.country).toBe("DK");
    expect(parseEvent({ n: "search", p: "forside" }, CHROME, "DK")?.country).toBeNull();
    expect(countryOf("XX")).toBe("XX");
    expect(countryOf("Denmark")).toBeNull();
    expect(countryOf("85.191.0.1")).toBeNull();
    expect(countryOf(null)).toBeNull();
  });

  test("the bar being shown is an event of its own, with nothing on it", () => {
    expect(parseEvent({ n: "consent_shown", p: "forside", d: { x: 1 } }, CHROME)?.props).toEqual({});
  });
});
