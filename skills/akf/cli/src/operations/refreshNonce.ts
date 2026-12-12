// From captures/home-list/POST-wp-admin-admin-ajax.php.shape.json (its answer with `nonce`).
// The list page asks for a fresh nonce on every load, because the one baked into the cached page
// goes stale; the grid's list call must carry it. WordPress tells admin-ajax.php calls apart by the
// `action` field, so the name carries it: both Operations share the one path.
import { z } from "zod";
import { defineOperation } from "../runtime/operation";

export default defineOperation({
  name: "POST /wp-admin/admin-ajax.php?action=akf_residential_properties_grid_refresh_nonce",
  effect: "read",
  rest: {
    method: "POST",
    path: "/wp-admin/admin-ajax.php",
    bodyType: "form",
    body: () => ({ action: "akf_residential_properties_grid_refresh_nonce" }),
  },
  variables: z.object({}),
  response: z.object({ data: z.object({ nonce: z.string().min(1) }) }),
});
