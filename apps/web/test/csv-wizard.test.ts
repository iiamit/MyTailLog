import { test } from "node:test";
import assert from "node:assert/strict";
import { claimField, columnsSummary, dateOrderLine, doubtLine } from "../src/lib/csv/wizard";
import type { ImportField } from "../src/lib/csv/fields";

// WEB-06: the v2 CSV wizard (Account › Import) words what the route returned. Every rule that matters stays in the
// route; these pin the copy and the one-column-per-field rule the Columns step keeps from today's wizard.

test("the Columns step names the file, its shape and the logbook", () => {
  assert.equal(
    columnsSummary({ file: "maintenance.csv", rows: 3, cols: 5, delimiter: ",", book: "Airframe" }),
    "maintenance.csv · 3 rows · 5 columns · comma-separated · into the Airframe logbook",
  );
  assert.equal(columnsSummary({ file: "x.tsv", rows: 1, cols: 1, delimiter: "\t", book: "Engine" }), "x.tsv · 1 row · 1 column · tab-separated · into the Engine logbook");
  assert.match(columnsSummary({ file: "x", rows: 2, cols: 2, delimiter: "#", book: "Other" }), /custom-separated/);
});

test("a field maps to one column at most; claiming it releases the other", () => {
  const m: ImportField[] = ["entry_date", "description", "tach", "ignore"];
  assert.deepEqual(claimField(m, 3, "tach"), ["entry_date", "description", "ignore", "tach"]);
  assert.deepEqual(claimField(m, 2, "ignore"), ["entry_date", "description", "ignore", "ignore"], "Don't import never releases another column");
  assert.deepEqual(m, ["entry_date", "description", "tach", "ignore"], "the mapping is not changed in place");
});

test("a doubtful mapping says so; a confident or ignored one stays quiet", () => {
  assert.equal(doubtLine("tach", 0.9), null);
  assert.equal(doubtLine("ignore", 0), null);
  assert.equal(doubtLine("hobbs", 0.42), "Not sure about this one (42% confident). Check it against the first value.");
});

test("the date order is explained with the dates that settled it, never guessed", () => {
  const rows = [["03/14/2026", "Annual"], ["03/04/2026", "Oil"]];
  const map: ImportField[] = ["entry_date", "description"];
  assert.equal(
    dateOrderLine({ kind: "resolved", format: "mdy" }, rows, map),
    "Dates read as month, day, year. Settled by 03/14/2026, where the middle number is past 12. Not guessed.",
  );
  assert.equal(
    dateOrderLine({ kind: "resolved", format: "dmy" }, [["14/03/2026", "x"]], map),
    "Dates read as day, month, year. Settled by 14/03/2026, where the first number is past 12. Not guessed.",
  );
  assert.equal(
    dateOrderLine({ kind: "resolved", format: "mdy" }, [["03/04/2026", "x"]], map),
    "Dates read as month, day, year. Settled by a date in the file where the middle number is past 12. Not guessed.",
    "the settling row can be past the sample the browser sees",
  );
  assert.equal(dateOrderLine({ kind: "resolved", format: "iso" }, rows, map), "Dates read as year, month, day. Not guessed.");
  assert.equal(dateOrderLine({ kind: "ambiguous", samples: [] }, rows, map), null, "the question is asked instead");
  assert.equal(dateOrderLine(null, rows, map), null);
});
