// From captures/home-list/GET-ledige-lejeboliger.shape.json (GET /ledige-lejeboliger/).
// The page carries every home in one JSON literal, `var _rentals = [...]`, in an inline script.
// Only the fields `home list` reads; the viewing's presenter (a person) is never read.
import { z } from "zod";
import { defineOperation } from "../runtime/operation";

export default defineOperation({
  name: "GET /ledige-lejeboliger/",
  effect: "read",
  rest: { method: "GET", path: "/ledige-lejeboliger/" },
  variables: z.object({}),
  html: {
    fields: {
      _rentals: { css: "script", jsVar: "_rentals" },
    },
  },
  response: z.object({
    _rentals: z.array(
      z.object({
        SagsNr: z.number(),
        Status: z.string().min(1),
        BoligType: z.string().min(1),
        Adresse1: z.string().min(1),
        PostNr: z.string().min(1) /* numeric string */,
        ByNavn: z.string().min(1),
        Rum: z.number().nullable(),
        Areal: z.string().min(1) /* numeric string */,
        Leje: z.number(),
        LejemaalBeskrivelse: z.string().nullable(),
        slug: z.string().min(1),
        // An ISO date-time, or 0 when the home is available now ("Ledig nu").
        availableDate: z.union([z.string(), z.number()]),
        facilities: z.object({ petsAllowed: z.boolean(), studyHousing: z.boolean() }),
        coordinates: z.object({ latitude: z.number(), longitude: z.number() }).nullable(),
        image: z.object({ urls: z.object({ regular: z.string() }) }).nullable(),
        presentation: z.object({ startAt: z.string(), endAt: z.string() }).nullable(),
      }),
    ),
  }),
});
