// From captures/home-list/POST-wp-admin-admin-ajax.php.shape.json (its answer with `results`).
// The list page's grid asks for its homes with this call (the page sends it as multipart; WordPress
// takes the same fields form-encoded). It only reads. Only the fields `home list` reads.
import { z } from "zod";
import { defineOperation } from "../runtime/operation";

export default defineOperation({
  name: "POST /wp-admin/admin-ajax.php?action=akf_residential_properties_grid_filter",
  effect: "read",
  rest: {
    method: "POST",
    path: "/wp-admin/admin-ajax.php",
    bodyType: "form",
    // Every home in one page, newest first, as the grid's first load asks (it asks for 8). With
    // petsAllowed, only the homes that allow pets, as the grid's "Husdyr tilladt" filter asks.
    body: (v) => ({
      action: "akf_residential_properties_grid_filter",
      nonce: v.nonce,
      mode: "properties",
      page: 1,
      per_page: 500,
      offset: 0,
      sort: "newest",
      ...(v.petsAllowed ? { pets_allowed: 1 } : {}),
    }),
  },
  variables: z.object({ nonce: z.string().min(1), petsAllowed: z.boolean().optional() }),
  response: z.object({
    data: z.object({
      total_count: z.number(),
      results: z.array(
        z.object({
          id: z.number(),
          permalink: z.string().min(1),
          image: z.string().nullable(),
          price: z.number().nullable(),
          size: z.number().nullable(),
          rooms: z.number().nullable(),
          available_from: z.string().nullable() /* ISO date string */,
          status: z.string().min(1),
          property_type: z.string().nullable(),
          city: z.string().nullable(),
          postal_code: z.string().nullable() /* numeric string */,
          address: z.string().min(1),
          building_id: z.number(),
          building_title: z.string().nullable(),
        }),
      ),
      // One marker per building, with its coordinates.
      markers: z.array(z.object({ id: z.number(), lat: z.number().nullable(), lng: z.number().nullable() })),
    }),
  }),
  needs: { nonce: { from: "POST /wp-admin/admin-ajax.php?action=akf_residential_properties_grid_refresh_nonce", pick: (r) => r.data.nonce } },
});
