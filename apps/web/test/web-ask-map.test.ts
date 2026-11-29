import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { entrySearchText, litStopIds, matches, parseMapParams, withParams } from "../src/lib/v2/books";

// WEB-11: Ask's map of matches (04 W-ASK-01) and `/logbooks/map?q=` light the stops holding matching entries.

const stops = [
  { id: "s1", entryIds: ["e1"] },
  { id: "s2", entryIds: ["e2", "e3"] },
  { id: "s3", entryIds: ["e4"] },
];

test("a stop is lit when it holds any matching entry", () => {
  assert.deepEqual([...litStopIds(stops, ["e3"])], ["s2"]);
  assert.deepEqual([...litStopIds(stops, ["e1", "e4", "nope"])].sort(), ["s1", "s3"]);
  assert.equal(litStopIds(stops, []).size, 0);
});

test("the map's q matches the same text the list searches, and survives the map's own links", () => {
  const t = { description: "Overhauled magneto", work_performed: null, parts: "Slick 4370", signature_name: "J. Smith", mechanic_cert_number: null, ad_refs: ["2011-10-09"], sb_refs: null };
  assert.ok(matches(entrySearchText(t), "magneto slick"));
  assert.ok(matches(entrySearchText(t), "2011-10-09"));
  assert.ok(!matches(entrySearchText(t), "propeller"));
  const p = parseMapParams({ q: " magneto ", stop: "e1" });
  assert.equal(p.q, "magneto");
  assert.match(withParams(p, { stop: undefined }), /q=magneto/);
});

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

test("Ask draws the matches on a RouteMap and links Open on the map", () => {
  const desk = read("../src/app/(v2)/v2/aircraft/[id]/ask/AskDesk.tsx");
  assert.match(desk, /<RouteMap[^>]*lit=\{lit\}[^>]*push/);
  assert.match(desk, /logbooks\/map\?q=/);
  const map = read("../src/app/(v2)/v2/aircraft/[id]/logbooks/map/page.tsx");
  assert.match(map, /lit=\{lit\}/);
  const route = read("../src/ui/RouteMap.tsx");
  assert.match(route, /litIds && !isLit \? 0\.4/, "unmatched stops drop to 40%");
});
