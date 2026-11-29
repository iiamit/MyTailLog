// Pure helpers for the CSV import wizard (W-ACCOUNT-01 Import: File, Columns, Create). The route does every check
// that matters; these only word what it returned. Kept free of the Anthropic SDK so the client bundle can use them.
import type { ImportField } from "./fields";

export type DateDetection =
  | { kind: "resolved"; format: "iso" | "mdy" | "dmy" }
  | { kind: "ambiguous"; samples: { raw: string; mdy: string; dmy: string }[] }
  | { kind: "conflict"; mdyRows: number[]; dmyRows: number[] }
  | { kind: "unrecognized"; samples: string[] };

export const DELIMITER_WORD: Record<string, string> = { ",": "comma", ";": "semicolon", "\t": "tab", "|": "pipe" };

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** "{file} · {rows} rows · {cols} columns · {separator}-separated · into the {book} logbook" */
export function columnsSummary(o: { file: string; rows: number; cols: number; delimiter: string; book: string }): string {
  return [
    o.file,
    plural(o.rows, "row"),
    plural(o.cols, "column"),
    `${DELIMITER_WORD[o.delimiter] ?? "custom"}-separated`,
    `into the ${o.book} logbook`,
  ].join(" · ");
}

/** A field maps to at most one column: claiming it for column `i` releases any other column that had it. */
export function claimField(mapping: ImportField[], i: number, field: ImportField): ImportField[] {
  return mapping.map((f, j) => (j === i ? field : field !== "ignore" && f === field ? "ignore" : f));
}

/** Below this the mapping is shown as doubtful and the owner is asked to check it. */
export const DOUBTFUL_BELOW = 0.75;

/** The doubt line under a column, or null when the mapping is confident (or the column is not imported). */
export function doubtLine(field: ImportField, confidence: number): string | null {
  if (field === "ignore" || confidence >= DOUBTFUL_BELOW) return null;
  return `Not sure about this one (${Math.round(Math.max(0, confidence) * 100)}% confident). Check it against the first value.`;
}

const ORDER_WORDS = { iso: "year, month, day", mdy: "month, day, year", dmy: "day, month, year" } as const;

/**
 * How the dates will be read, in words, with the sample dates that settled it where the first rows hold one. The
 * route reads the whole column; only the first rows reach the browser, so an example is shown only when one is there.
 */
export function dateOrderLine(detection: DateDetection | null, sampleRows: string[][], mapping: ImportField[]): string | null {
  if (detection?.kind !== "resolved") return null;
  if (detection.format === "iso") return "Dates read as year, month, day. Not guessed.";
  const col = mapping.indexOf("entry_date");
  const settling = col < 0 ? [] : sampleRows
    .map((r) => (r[col] ?? "").trim())
    .filter((v) => {
      const parts = /^(\d{1,2})[/.-](\d{1,2})[/.-]\d{2,4}$/.exec(v);
      if (!parts) return false;
      return Number(detection.format === "mdy" ? parts[2] : parts[1]) > 12;
    });
  const examples = [...new Set(settling)].slice(0, 2);
  const which = detection.format === "mdy" ? "middle" : "first";
  return examples.length
    ? `Dates read as ${ORDER_WORDS[detection.format]}. Settled by ${examples.join(" and ")}, where the ${which} number is past 12. Not guessed.`
    : `Dates read as ${ORDER_WORDS[detection.format]}. Settled by a date in the file where the ${which} number is past 12. Not guessed.`;
}
