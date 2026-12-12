import { expect, test } from "bun:test";
import { flightValue } from "../src/lib/flight";

// A page as Next.js sends it: rows split over several pushes, a long text as its own T row (byte length, so "ø" counts 2).
const rows = '1:"$Sreact.fragment"\n2:Tb,Lys og stø\n3:["$","div",null,{"initialLeases":{"hits":[{"apartment_text":"$2","street":"$$5"}],"nbHits":1}}]\n';
const page = (data: string) =>
  `<html><body><script>self.__next_f.push([1,${JSON.stringify(data.slice(0, 20))}])</script>` +
  `<script>self.__next_f.push([1,${JSON.stringify(data.slice(20))}])</script></body></html>`;

test("reads a key from the flight rows, resolving text rows and $$ escapes", () => {
  expect(flightValue(page(rows), "initialLeases")).toEqual({ hits: [{ apartment_text: "Lys og stø", street: "$5" }], nbHits: 1 });
});

test("null when no row holds the key", () => {
  expect(flightValue(page('1:"$Sreact.fragment"\n'), "initialLeases")).toBeNull();
});
