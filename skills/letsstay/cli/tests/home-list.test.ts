// `home list` turns the site's answer into homes; invented values, no site.
import { expect, test } from "bun:test";
import homeList from "../src/commands/home-list";

const unit = (id: number, image_url: string | null) => ({
  id,
  address: "Testvej 1, 2. tv",
  postcode: "2000",
  area: 50,
  rooms: 2,
  price: 9000,
  date: null,
  group_id: 10,
  type: null,
  facilities: [],
  propertyId: null,
  url: `https://letsstay.dk/unit/test/${id}`,
  image_url,
});

test("the site's 'no picture' placeholder is no photo", async () => {
  const units = [
    unit(1, "https://letsstay.dk/wp-content/plugins/estatetool/assets/images/no-picture.jpg"),
    unit(2, "https://example.test/media/bolig/photo.jpg"),
  ];
  const call = async (op: { name: string }) =>
    op.name === "GET /find-bolig/"
      ? { nonce: "n", propertyIds: "1", groupIds: "10", dealings: "1", limit: "9", formId: "1" }
      : { data: { units, units_data: { types: [], properties: [] } } };
  const { homes } = (await homeList.run({}, { call } as any)) as { homes: { id: string; imageUrl: string | null }[] };
  expect(homes.map((h) => [h.id, h.imageUrl])).toEqual([
    ["1", null],
    ["2", "https://example.test/media/bolig/photo.jpg"],
  ]);
});
