import { z } from "zod";
import { defineCommand } from "../runtime/command";
import listProperties from "../operations/listProperties";
import refreshNonce from "../operations/refreshNonce";

// The status the list gives a home that can be rented now; RESERVED and DONE (let) are left out.
const AVAILABLE = "AVAILABLE";

// The list page's own labels for property_type (window.akfResultsGrid.labels).
const TYPES: Record<string, string> = { APARTMENT: "Lejlighed", TOWN_HOUSE: "Rækkehus", HOUSE: "Hus" };

export default defineCommand({
  name: "home list",
  summary:
    "AKF's available rental homes in Denmark (reserved and let homes left out): address, postcode, city, building, type, rooms, size, rent, move-in date, pets allowed, coordinates, photo and link",
  args: z.object({}),
  uses: [refreshNonce, listProperties],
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
        petsAllowed: z.boolean(),
        latitude: z.number().nullable(),
        longitude: z.number().nullable(),
        imageUrl: z.string().nullable(),
      }),
    ),
  }),
  run: async (_args, { call }) => {
    const { data: { nonce } } = await call(refreshNonce, {});
    const { data } = await call(listProperties, { nonce });
    // AKF states for every home whether pets are allowed; the list gives it only through its filter.
    const { data: pets } = await call(listProperties, { nonce, petsAllowed: true });
    // One page must hold the whole list: a list cut short would read as homes that were let.
    for (const list of [data, pets]) {
      if (list.results.length < list.total_count) {
        throw new Error(`the list answered ${list.results.length} of ${list.total_count} homes in one page`);
      }
    }
    const petsAllowed = new Set(pets.results.map((r) => r.id));
    const buildings = new Map(data.markers.map((m) => [m.id, m]));
    return {
      homes: data.results
        .filter((r) => r.status === AVAILABLE && /^\d{4}$/.test(r.postal_code ?? "") && (r.size ?? 0) > 0 && (r.price ?? 0) > 0)
        .map((r) => {
          const building = buildings.get(r.building_id);
          return {
            id: String(r.id),
            url: r.permalink,
            // "Venezuelavej 14, 1. mf.": street, number, floor and door, without postcode and city.
            address: r.address,
            postcode: r.postal_code!,
            city: r.city || null,
            title: r.building_title || null,
            type: r.property_type ? (TYPES[r.property_type] ?? r.property_type) : null,
            rooms: r.rooms,
            areaM2: r.size!,
            rentDKK: r.price!,
            availableFrom: /^\d{4}-\d{2}-\d{2}$/.test(r.available_from ?? "") ? r.available_from : null,
            petsAllowed: petsAllowed.has(r.id),
            latitude: building?.lat ?? null,
            longitude: building?.lng ?? null,
            imageUrl: r.image || null,
          };
        }),
    };
  },
});
