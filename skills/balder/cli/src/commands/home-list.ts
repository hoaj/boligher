import { z } from "zod";
import { defineCommand } from "../runtime/command";
import listLeases from "../operations/listLeases";

// The status the list gives a home that can be rented now; anything else (reserved, let) is left out.
const AVAILABLE = "Ledig";

/** Contentful serves the uploaded original, some over 13 MB; its image API gives a 1600 px JPEG instead. */
export function photoUrl(original: string): string {
  return `${original}?w=1600&fm=jpg&q=80`;
}

export default defineCommand({
  name: "home list",
  summary:
    "Balder's available rental homes in Denmark (reserved and let homes left out): address, postcode, city, title, rooms, size, rent, move-in date (null = available now), description, coordinates, photo and link",
  args: z.object({}),
  uses: [listLeases],
  output: z.object({
    homes: z.array(
      z.object({
        id: z.string().min(1),
        url: z.string().min(1),
        address: z.string().min(1),
        postcode: z.string().min(1),
        city: z.string().nullable(),
        title: z.string().nullable(),
        type: z.string().nullable(),
        rooms: z.number().nullable(),
        areaM2: z.number().positive(),
        rentDKK: z.number().positive(),
        availableFrom: z.string().nullable(),
        description: z.string().nullable(),
        latitude: z.number().nullable(),
        longitude: z.number().nullable(),
        imageUrl: z.string().nullable(),
      }),
    ),
  }),
  run: async (_args, { call }) => {
    const { hits, today } = await call(listLeases, {});
    return {
      homes: hits
        // A home without a usable postcode, size or rent cannot be listed.
        .filter((h) => h.status === AVAILABLE && /^\d{4}$/.test(h.postal_code ?? "") && (h.gross_area ?? 0) > 0 && (h.rent ?? 0) > 0)
        .map((h) => ({
          id: h.objectID,
          url: `https://www.balder.dk/lejeboliger/${h.slug}`,
          address: h.street,
          postcode: h.postal_code!,
          city: h.city || null,
          title: h.headline || null,
          // The list gives no home type.
          type: null,
          rooms: h.number_of_rooms,
          areaM2: h.gross_area!,
          rentDKK: h.rent!,
          availableFrom: h.acquisition_date && h.acquisition_date > today ? h.acquisition_date.slice(0, 10) : null,
          description: h.apartment_text || null,
          latitude: h._geo?.lat ?? null,
          longitude: h._geo?.lng ?? null,
          imageUrl: h.images[0] ? photoUrl(h.images[0]) : null,
        })),
    };
  },
});
