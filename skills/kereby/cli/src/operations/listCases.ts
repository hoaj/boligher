// From captures/home-list/GET-bolig.shape.json (GET /bolig/).
// The page lists every home as an article.jorato-case-card whose data-* attributes carry its
// state, postcode, rooms, rent, size and coordinates. Only the fields `home list` reads.
import { z } from "zod";
import { defineOperation } from "../runtime/operation";

export default defineOperation({
  name: "GET /bolig/",
  effect: "read",
  rest: { method: "GET", path: "/bolig/" },
  variables: z.object({}),
  html: {
    fields: {
      cards: {
        // The results section is on the page even with no homes; the cards sit in several grid columns inside it.
        each: "article.jorato-case-card",
        in: "section.jorato-case-results",
        fields: {
          id: { css: ":scope", attr: "data-card-id" },
          state: { css: ":scope", attr: "data-state" },
          zip: { css: ":scope", attr: "data-zip" },
          rooms: { css: ":scope", attr: "data-rooms" },
          rent: { css: ":scope", attr: "data-rent" },
          size: { css: ":scope", attr: "data-size" },
          lat: { css: ":scope", attr: "data-lat" },
          lng: { css: ":scope", attr: "data-lng" },
          href: { css: "a.jorato-case-card__link", attr: "href" },
          location: "span.jorato-case-card__location-text",
          headline: "p.jorato-case-card__headline",
          image: { css: "img.jorato-case-card__slide-img", attr: "src" },
        },
      },
    },
  },
  response: z.object({
    cards: z.array(
      z.object({
        id: z.string().min(1),
        state: z.string().min(1),
        zip: z.string().nullable(),
        rooms: z.string().nullable(),
        rent: z.string().nullable(),
        size: z.string().nullable(),
        lat: z.string().nullable(),
        lng: z.string().nullable(),
        // A let or reserved home may have no link; an available one always has (checked in the command's output).
        href: z.string().nullable(),
        location: z.string().nullable(),
        headline: z.string().nullable(),
        image: z.string().nullable(),
      }),
    ),
  }),
});
