import { expect, test } from "bun:test";
import { mentions } from "./amenities";

/**
 * The mention filter is the half that runs without a model, and it carries the
 * standing guarantee: a chip only ever appears for a facility the post names.
 * judgeAmenities() intersects the model's answer with this set, so whatever the
 * model says, it can only narrow — never add.
 */
test("only a named facility is a candidate", () => {
  // The bug a bare pattern shipped: "opvaskemaskine" CONTAINS "vaskemaskine",
  // so every dishwasher was also proposing a washing machine.
  expect(mentions("Køkken med opvaskemaskine, spisebord og sofa.")).toEqual(["dishwasher"]);
  expect(mentions("Lejligheden har: * Vaskemaskine * Opvaskemaskine")).toEqual([
    "washing_machine",
    "dishwasher",
  ]);
  expect(mentions("Stor altan med aftensol.")).toEqual(["balcony"]);
  expect(mentions("a large bathroom with a washing machine and a kitchen with a dishwasher")).toEqual([
    "washing_machine",
    "dishwasher",
  ]);
  expect(mentions("Værelset er 12 kvm og koster 7.000 kr. inkl. el og internet.")).toEqual([]);
  // A French balcony still MENTIONS a balcony — the filter's job is only to
  // find the subject. Whether it counts is the judge's call, and it says no.
  expect(mentions("2-værelses lejlighed med fransk altan")).toEqual(["balcony"]);
  // Altan and terrasse are separate subjects now, so neither answers for the
  // other. A post naming both raises both, and the judge picks.
  expect(mentions("Lejligheden er 68 m2 med egen terrasse")).toEqual(["terrace"]);
  expect(mentions("Stor altan og en terrasse mod gården")).toEqual(["balcony", "terrace"]);
  expect(mentions("Hyggelig 1-værelses med tagterrasse")).toEqual(["terrace"]);
});
