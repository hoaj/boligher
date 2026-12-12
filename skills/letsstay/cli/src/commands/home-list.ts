import { z } from "zod";
import { defineCommand } from "../runtime/command";
import getListPage from "../operations/getListPage";
import listUnits from "../operations/listUnits";

// The status group of a home that can be rented now ("Ledig" on the list); the list also shows 50, "Kontrakt" (let).
const AVAILABLE = 10;

/** yyyymmdd as an ISO date; null when no date is given. */
const isoDate = (d: number | null) => {
  const s = String(d ?? "");
  return /^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6)}` : null;
};

/** The property's description as plain text: paragraphs and list items on lines of their own. */
const plainText = (html: string | null) => {
  const text = (html ?? "")
    .replace(/<br\s*\/?>|<\/(p|div|li|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
  return text || null;
};

export default defineCommand({
  name: "home list",
  summary:
    "Lets Stay's available rental homes in Denmark (let homes left out): address, postcode, city, type, rooms, size, rent, move-in date, the property's description, coordinates, photo and link",
  args: z.object({}),
  uses: [getListPage, listUnits],
  output: z.object({
    homes: z.array(
      z.object({
        id: z.string().min(1),
        url: z.string().min(1),
        address: z.string().min(1),
        postcode: z.string().min(1),
        city: z.string().nullable(),
        type: z.string().nullable(),
        rooms: z.number().nullable(),
        areaM2: z.number().positive(),
        rentDKK: z.number().positive(),
        availableFrom: z.string().nullable(),
        description: z.string().nullable(),
        petsAllowed: z.boolean(),
        latitude: z.number().nullable(),
        longitude: z.number().nullable(),
        imageUrl: z.string().nullable(),
      }),
    ),
  }),
  run: async (_args, { call }) => {
    const form = await call(getListPage, {});
    const { data } = await call(listUnits, {
      _wpnonce: form.nonce,
      p_id: form.propertyIds,
      group_id: form.groupIds,
      dealings: form.dealings,
      limit: form.limit,
      form_id: form.formId,
    });
    const types = new Map(data.units_data.types.map((t) => [t.id, t.title_dk]));
    const properties = new Map(data.units_data.properties.map((p) => [p.id, p]));
    return {
      homes: data.units
        // A home without a postcode, size or rent cannot be shown; it is left out.
        .filter((u) => u.group_id === AVAILABLE && /^\d{4}$/.test(u.postcode) && (u.area ?? 0) > 0 && (u.price ?? 0) > 0)
        .map((u) => {
          const property = u.propertyId === null ? undefined : properties.get(u.propertyId);
          // The property's own postcode and city; a home in another postcode gets no city.
          const sameTown = property && String(property.zipcode) === u.postcode;
          const [lat, lng] = (property?.geocode ?? "").split(",").map((n) => (n.trim() ? Number(n) : NaN));
          const located = Number.isFinite(lat) && Number.isFinite(lng);
          return {
            id: String(u.id),
            url: u.url,
            address: u.address.trim(),
            postcode: u.postcode,
            city: (sameTown && property.zipcode_city?.trim()) || null,
            type: (u.type !== null && types.get(u.type)) || null,
            rooms: u.rooms,
            areaM2: u.area!,
            rentDKK: u.price!,
            availableFrom: isoDate(u.date),
            description: plainText(property?.description_dk ?? null),
            petsAllowed: u.facilities.includes("domestic_animal"),
            latitude: located ? lat! : null,
            longitude: located ? lng! : null,
            // A home without a photo gets the site's grey "no picture" placeholder (no-picture.jpg).
            imageUrl: (u.image_url && !u.image_url.includes("/no-picture.") && u.image_url) || null,
          };
        }),
    };
  },
});
