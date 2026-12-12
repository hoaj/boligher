// From captures/home-list/GET-wp-admin-admin-ajax.php.shape.json (GET /wp-admin/admin-ajax.php).
// The list page's script sends its hidden form here (action estl_units_init) and renders the homes from the answer.
// Only the fields `home list` reads.
import { z } from "zod";
import { defineOperation } from "../runtime/operation";

const page = "GET /find-bolig/";

export default defineOperation({
  name: "GET /wp-admin/admin-ajax.php",
  effect: "read",
  rest: {
    method: "GET",
    path: "/wp-admin/admin-ajax.php",
    query: (v) => ({
      action: "estl_units_init",
      _wpnonce: v._wpnonce,
      p_id: v.p_id,
      group_id: v.group_id,
      dealings: v.dealings,
      limit: v.limit,
      form_id: v.form_id,
    }),
  },
  variables: z.object({
    _wpnonce: z.string().min(1),
    p_id: z.string().min(1),
    group_id: z.string().min(1),
    dealings: z.string().min(1),
    limit: z.string().min(1),
    form_id: z.string().min(1),
  }),
  needs: {
    _wpnonce: { from: page, pick: (r) => r.nonce },
    p_id: { from: page, pick: (r) => r.propertyIds },
    group_id: { from: page, pick: (r) => r.groupIds },
    dealings: { from: page, pick: (r) => r.dealings },
    limit: { from: page, pick: (r) => r.limit },
    form_id: { from: page, pick: (r) => r.formId },
  },
  response: z.object({
    data: z.object({
      units: z.array(
        z.object({
          id: z.number(),
          address: z.string(),
          postcode: z.string(),
          area: z.number().nullable(),
          rooms: z.number().nullable(),
          price: z.number().nullable(),
          // yyyymmdd, the move-in date; 0 or null when none is given.
          date: z.number().nullable(),
          // The status group: 10 is "Ledig" (available), 50 "Kontrakt" (let).
          group_id: z.number(),
          type: z.number().nullable(),
          facilities: z.array(z.string()),
          propertyId: z.number().nullable(),
          url: z.string().min(1),
          image_url: z.string().nullable(),
        }),
      ),
      units_data: z.object({
        types: z.array(z.object({ id: z.number(), title_dk: z.string() })),
        properties: z.array(
          z.object({
            id: z.number(),
            zipcode: z.number().nullable(),
            zipcode_city: z.string().nullable(),
            // "55.66,12.55", or "" when the property has none.
            geocode: z.string().nullable(),
            description_dk: z.string().nullable(),
          }),
        ),
      }),
    }),
  }),
});
