import { z } from "zod";
import { defineCommand } from "../runtime/command";
import listCases from "../operations/listCases";

// The state the list gives a home that can be rented now; "reserved" and "completed" (let) are left out.
const AVAILABLE = "available";

const num = (s: string | null) => (s && Number.isFinite(Number(s)) ? Number(s) : null);

export default defineCommand({
  name: "home list",
  summary:
    "Kereby's available rental homes in Copenhagen (reserved and let homes left out): address, postcode, city, title, rooms, size, rent, coordinates, photo and link",
  args: z.object({}),
  uses: [listCases],
  output: z.object({
    homes: z.array(
      z.object({
        id: z.string().min(1),
        url: z.string().min(1),
        address: z.string().min(1),
        postcode: z.string().min(1),
        city: z.string().nullable(),
        title: z.string().nullable(),
        rooms: z.number().nullable(),
        areaM2: z.number().positive(),
        rentDKK: z.number().positive(),
        latitude: z.number().nullable(),
        longitude: z.number().nullable(),
        imageUrl: z.string().nullable(),
      }),
    ),
  }),
  run: async (_args, { call }) => {
    const { cards } = await call(listCases, {});
    return {
      homes: cards
        .filter((c) => c.state === AVAILABLE)
        .map((c) => {
          // "Dantes Plads 4, 4. th., 1556 København V": the street part, then the postcode and city.
          const location = c.location ?? "";
          const at = c.zip ? location.lastIndexOf(`, ${c.zip} `) : -1;
          return {
            id: c.id,
            url: c.href ?? "",
            address: at >= 0 ? location.slice(0, at) : location,
            postcode: c.zip ?? "",
            city: at >= 0 ? location.slice(at + c.zip!.length + 3) || null : null,
            title: c.headline,
            rooms: num(c.rooms),
            areaM2: num(c.size) ?? 0,
            rentDKK: num(c.rent) ?? 0,
            latitude: num(c.lat),
            longitude: num(c.lng),
            imageUrl: c.image,
          };
        }),
    };
  },
});
