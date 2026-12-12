import { z } from "zod";
import { defineCommand } from "../runtime/command";
import listProperties from "../operations/listProperties";

// The status the list gives a home that can be rented now; "RESERVED" is left out (let homes are not listed).
const AVAILABLE = "AVAILABLE";
// The most the API answers per page.
const PAGE_SIZE = 100;

/** Today as yyyy-mm-dd in Copenhagen. */
const today = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Copenhagen" });

/**
 * The move-in date, or null when it is today or past (available now). The site shows the
 * timestamp's UTC date ("…T23:00:00.000+00:00" and "…T00:00:00.000+00:00" alike), so that is the date.
 */
const availableFrom = (iso: string | null) => {
  const day = iso?.slice(0, 10) ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  return day > today() ? day : null;
};

/** The description's HTML as plain text: one paragraph or line break per line. */
const plainText = (html: string | null | undefined) => {
  const text = (html ?? "")
    .replace(/<br\s*\/?>|<\/(p|div|li|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
  return text || null;
};

export default defineCommand({
  name: "home list",
  summary:
    "Newsec's available rental homes in Denmark (reserved and let homes left out): address, postcode, city, type, title, rooms, size, rent, move-in date (null = available now), pets, coordinates, photo and link",
  args: z.object({}),
  uses: [listProperties],
  output: z.object({
    homes: z.array(
      z.object({
        id: z.string().min(1),
        url: z.string().min(1),
        address: z.string().min(1),
        postcode: z.string().min(1),
        city: z.string().nullable(),
        type: z.string().nullable(),
        title: z.string().nullable(),
        rooms: z.number().nullable(),
        areaM2: z.number().positive(),
        rentDKK: z.number().positive(),
        availableFrom: z.string().nullable(),
        description: z.string().nullable(),
        petsAllowed: z.boolean().optional(),
        latitude: z.number().nullable(),
        longitude: z.number().nullable(),
        imageUrl: z.string().nullable(),
      }),
    ),
  }),
  run: async (_args, { call }) => {
    const results = [];
    for (let page = 1; ; page++) {
      const answer = await call(listProperties, { page: String(page), pageSize: String(PAGE_SIZE) });
      results.push(...answer.results);
      if (answer.results.length < PAGE_SIZE || results.length >= answer.total) break;
    }
    return {
      homes: results
        .filter((p) => p.transactionStatus === AVAILABLE)
        // A home without a usable postcode, address, size or rent cannot be listed.
        .filter((p) => /^\d{4}$/.test(p.address.zipCode ?? "") && p.address.address && (p.size ?? 0) > 0 && (p.rent ?? 0) > 0)
        .map((p) => {
          // "Husdyr tilladt" or "Husdyr ikke tilladt"; no such line says nothing either way.
          const pets = p.infoSections.flatMap((s) => s.iconList ?? []).find((i) => i.icon === "PetsAllowedIcon")?.label;
          return {
            id: p.id,
            url: `https://bolig.newsec.dk/property/${p.id}`,
            address: p.address.address!,
            postcode: p.address.zipCode!,
            city: p.address.city || null,
            type: p.propertyCardString?.split("▪")[0]?.trim() || null,
            title: p.title || null,
            rooms: p.rooms || null,
            areaM2: p.size!,
            rentDKK: p.rent!,
            availableFrom: availableFrom(p.availableFrom),
            description: plainText(p.description?.da),
            ...(pets && { petsAllowed: !/ikke/i.test(pets) }),
            latitude: p.address.location?.lat ?? null,
            longitude: p.address.location?.lng ?? null,
            imageUrl: p.featuredImage?.url || null,
          };
        }),
    };
  },
});
