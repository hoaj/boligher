// From captures/home-list/GET-find-bolig.shape.json (GET /find-bolig/).
// The page carries a hidden form (#estatetool_units_1_form_init) whose fields the page's script sends to
// admin-ajax.php to load the list: a nonce and the list's filters. Only the fields `home list` passes on.
import { z } from "zod";
import { defineOperation } from "../runtime/operation";

const FORM = "form#estatetool_units_1_form_init";

export default defineOperation({
  name: "GET /find-bolig/",
  effect: "read",
  rest: { method: "GET", path: "/find-bolig/" },
  variables: z.object({}),
  html: {
    fields: {
      nonce: { css: `${FORM} input[name="_wpnonce"]`, attr: "value" },
      propertyIds: { css: `${FORM} input[name="p_id"]`, attr: "value" },
      groupIds: { css: `${FORM} input[name="group_id"]`, attr: "value" },
      dealings: { css: `${FORM} input[name="dealings"]`, attr: "value" },
      limit: { css: `${FORM} input[name="limit"]`, attr: "value" },
      formId: { css: `${FORM} input[name="form_id"]`, attr: "value" },
    },
  },
  response: z.object({
    nonce: z.string().min(1),
    propertyIds: z.string().min(1),
    groupIds: z.string().min(1),
    dealings: z.string().min(1),
    limit: z.string().min(1),
    formId: z.string().min(1),
  }),
});
