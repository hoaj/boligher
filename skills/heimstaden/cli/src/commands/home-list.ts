import { z } from "zod";
import { defineCommand } from "../runtime/command";
import listRentals from "../operations/listRentals";

// The status the list gives a home that can be rented now; anything else (reserved, let) is left out.
const AVAILABLE = "Klar til udlejning";

export default defineCommand({
  name: "home list",
  summary:
    "Heimstaden's available rental homes in Denmark (reserved and let homes left out): address, postcode, rent, size, rooms, move-in date (null = available now), link, photo and viewing time",
  args: z.object({}),
  uses: [listRentals],
  output: z.object({
    homes: z.array(
      z.object({
        id: z.string().min(1),
        url: z.string().min(1),
        address: z.string().min(1),
        postcode: z.string().min(1),
        city: z.string().min(1),
        type: z.string().min(1),
        rooms: z.number().nullable(),
        areaM2: z.number().positive(),
        rentDKK: z.number().positive(),
        availableFrom: z.string().nullable(),
        description: z.string().nullable(),
        studentHousing: z.boolean(),
        petsAllowed: z.boolean(),
        latitude: z.number().nullable(),
        longitude: z.number().nullable(),
        imageUrl: z.string().nullable(),
        viewing: z.object({ startAt: z.string(), endAt: z.string() }).nullable(),
      }),
    ),
  }),
  run: async (_args, { call }) => {
    const { _rentals } = await call(listRentals, {});
    return {
      homes: _rentals
        .filter((r) => r.Status === AVAILABLE)
        .map((r) => ({
          id: String(r.SagsNr),
          url: `https://www.heimstaden.dk/lejebolig/${r.slug}/`,
          address: r.Adresse1,
          postcode: r.PostNr,
          city: r.ByNavn,
          type: r.BoligType,
          rooms: r.Rum,
          areaM2: Number(r.Areal),
          rentDKK: r.Leje,
          availableFrom: typeof r.availableDate === "string" ? r.availableDate.slice(0, 10) : null,
          description: r.LejemaalBeskrivelse || null,
          studentHousing: r.facilities.studyHousing,
          petsAllowed: r.facilities.petsAllowed,
          latitude: r.coordinates?.latitude ?? null,
          longitude: r.coordinates?.longitude ?? null,
          imageUrl: r.image?.urls.regular ?? null,
          viewing: r.presentation ? { startAt: r.presentation.startAt, endAt: r.presentation.endAt } : null,
        })),
    };
  },
});
