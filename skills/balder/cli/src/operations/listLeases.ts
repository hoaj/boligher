// From captures/home-list/GET-lejeboliger.shape.json (GET /lejeboliger).
// The page is a Next.js App Router page: no JSON call carries the homes (the search box asks
// api.balder.dk, which the CLI never calls), and its server-rendered cards carry no data-* attributes.
// Every available home is in the page's own flight data, as `initialLeases` ({ hits, nbHits, today }),
// which the runtime's CSS picker cannot read: the Contract takes the page as text and reads it
// with lib/flight.ts. Only the fields `home list` reads.
import { z } from "zod";
import { defineOperation } from "../runtime/operation";
import { flightValue } from "../lib/flight";

const lease = z.object({
  objectID: z.string().min(1),
  status: z.string().min(1),
  slug: z.string().min(1),
  street: z.string().min(1),
  postal_code: z.string().nullable(),
  city: z.string().nullable(),
  number_of_rooms: z.number().nullable(),
  gross_area: z.number().nullable(),
  rent: z.number().nullable(),
  // The move-in date, ISO yyyy-mm-dd; a past date means the home is free now.
  acquisition_date: z.string().nullable(),
  headline: z.string().nullable(),
  apartment_text: z.string().nullable(),
  images: z.array(z.string()),
  _geo: z.object({ lat: z.number(), lng: z.number() }).nullable(),
});

export default defineOperation({
  name: "GET /lejeboliger",
  effect: "read",
  rest: { method: "GET", path: "/lejeboliger" },
  variables: z.object({}),
  response: z
    .string()
    .transform((page) => flightValue(page, "initialLeases"))
    .pipe(
      z
        .object({ hits: z.array(lease), nbHits: z.number(), today: z.string().min(1) })
        // The page carries every available home at once; a page that starts holding back some of them is Drift.
        .refine((r) => r.hits.length === r.nbHits, { path: ["nbHits"], message: "the page no longer carries every home" }),
    ),
});
