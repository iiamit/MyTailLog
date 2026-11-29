import { test } from "node:test";
import assert from "node:assert/strict";
import { FINDING_GROUPS, firstReadLogbookId } from "../src/lib/firstRead";

// WEB-14: which book First read opens, and the order of its finding groups (04 W-BOOKS-09).

test("First read opens the asked book, else the airframe, else the first book with pages", () => {
  const logbook = [
    { id: "af", type: "airframe" }, { id: "en", type: "engine" }, { id: "pr", type: "prop" }, { id: "ot", type: "other" },
  ] as never;
  const page = [{ logbook_id: "en" }, { logbook_id: "pr" }] as never;
  assert.equal(firstReadLogbookId({ logbook, page }, "engine"), "en");
  assert.equal(firstReadLogbookId({ logbook, page }, null), "af");
  assert.equal(firstReadLogbookId({ logbook, page }, "other"), "af", "Other has no line of its own");
  assert.equal(firstReadLogbookId({ logbook: [{ id: "pr", type: "prop" }, { id: "en", type: "engine" }] as never, page: [{ logbook_id: "en" }] as never }, undefined), "en");
  assert.equal(firstReadLogbookId({ logbook: [] as never, page: [] as never }, "airframe"), null);
  assert.deepEqual(FINDING_GROUPS.map((g) => g.title), ["Gaps", "Repairs that recur", "Big changes", "Annuals", "ADs mentioned, not tracked"]);
});
