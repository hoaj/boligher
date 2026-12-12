// From captures/home-list/POST-api-residential-leasing-properties.shape.json (POST /api/residential-leasing/properties).
// The search page's list of homes, sent as a POST that only reads: with no filters it answers the homes
// that are on the market (available or reserved), never the let ones. Only the fields `home list` reads.
import { z } from "zod";
import { defineOperation } from "../runtime/operation";

export default defineOperation({
  name: "POST /api/residential-leasing/properties",
  effect: "read",
  rest: {
    method: "POST",
    path: "/api/residential-leasing/properties",
    query: (v) => ({ page: v.page, pageSize: v.pageSize }),
    // No filters, as the search page sends it before the visitor picks any.
    body: () => ({}),
  },
  variables: z.object({
    page: z.string(),
    pageSize: z.string(),
  }),
  response: z.object({
    total: z.number(),
    results: z.array(
      z.object({
        id: z.string().min(1),
        title: z.string().nullable(),
        description: z.object({ da: z.string().nullable().optional() }).nullable().optional(),
        // "Lejlighed ▪︎ 95 m² ▪︎ 3 Værelser ▪︎ …": the card's first part is the site's home type.
        propertyCardString: z.string().nullable(),
        size: z.number().nullable(),
        rooms: z.number().nullable(),
        rent: z.number().nullable(),
        availableFrom: z.string().nullable() /* ISO date-time string */,
        featuredImage: z.object({ url: z.string() }).nullable(),
        transactionStatus: z.string().min(1),
        address: z.object({
          address: z.string().nullable(),
          city: z.string().nullable(),
          zipCode: z.string().nullable() /* numeric string */,
          location: z.object({ lat: z.number(), lng: z.number() }).nullable().optional(),
        }),
        infoSections: z.array(
          z.object({
            iconList: z.array(z.object({ label: z.string(), icon: z.string() })).optional(),
          }),
        ),
      }),
    ),
  }),
  needs: { page: { value: "1" }, pageSize: { value: "100" } },
});
