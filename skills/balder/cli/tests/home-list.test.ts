import { expect, test } from "bun:test";
import { photoUrl } from "../src/commands/home-list";

test("the photo is a resized JPEG, not the full-size original", () => {
  expect(photoUrl("https://images.ctfassets.net/space/asset/hash/photo.JPG")).toBe(
    "https://images.ctfassets.net/space/asset/hash/photo.JPG?w=1600&fm=jpg&q=80",
  );
});
