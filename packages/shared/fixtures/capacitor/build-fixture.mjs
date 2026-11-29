// Writes the synthetic Capacitor fixture the native importer tests read (05 §29.3, NAT-05):
//   mytaillogSQLite.db     the previous app's database, schema as apps/mobile/src/db.ts creates it (queue v2)
//   mytaillogSQLite-v1.db  a queue from before the v2 upgrade (no base or status column)
//   uploads/<id>.json/.b64 one held document, as apps/mobile/src/blob-upload.ts writes it
// Every id, tail and value here is made up. Run with Node 22.5 or later:
//   node packages/shared/fixtures/capacitor/build-fixture.mjs
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

// The schema exactly as apps/mobile/src/db.ts initDb() creates it.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS records (
  table_name TEXT NOT NULL,
  id         TEXT NOT NULL,
  data       TEXT NOT NULL,
  seq        INTEGER NOT NULL,
  PRIMARY KEY (table_name, id)
);
CREATE INDEX IF NOT EXISTS records_table_idx ON records (table_name);
CREATE TABLE IF NOT EXISTS sync_state (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS capture_queue (
  id             TEXT PRIMARY KEY,
  aircraft_id    TEXT NOT NULL,
  logbook_id     TEXT NOT NULL,
  page_sequence  INTEGER,
  captured_at    TEXT,
  is_handwritten INTEGER NOT NULL DEFAULT 1,
  image          TEXT NOT NULL,
  thumbnail      TEXT
);
CREATE TABLE IF NOT EXISTS action_queue (
  id          TEXT PRIMARY KEY,
  aircraft_id TEXT NOT NULL,
  type        TEXT NOT NULL,
  label       TEXT NOT NULL,
  payload     TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  error       TEXT,
  base        TEXT,
  status      TEXT NOT NULL DEFAULT 'pending',
  server_row  TEXT,
  retry_after TEXT
);`;

const A1 = "00000000-0000-4000-8000-0000000000a1";
const A2 = "00000000-0000-4000-8000-0000000000a2";
const BOOK_AIRFRAME = "00000000-0000-4000-8000-0000000000b1";
const BOOK_ENGINE = "00000000-0000-4000-8000-0000000000b2";
const ITEM = "00000000-0000-4000-8000-0000000000c1";
const SQUAWK = "00000000-0000-4000-8000-0000000000d1";

// A 1x1 grey JPEG; the importer never decodes it, it only moves the bytes.
const JPEG = "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=";

/** Rows of action_queue: id, aircraft, type, label, payload, created_at, attempts, error, base, status, server_row. */
const ACTIONS = [
  // Queued by a current 1.x build: already the contract shape (apps/mobile/src/actions.ts queueAction).
  ["00000000-0000-4000-8000-000000000001", A1, "reading.create", "Tach 4141.6",
    { id: "00000000-0000-4000-8000-000000000001", date: "2026-10-02", tach: 4141.6 }, "2026-10-02T15:04:05.000Z", 0, null, null, "pending", null],
  // A 1.x row still in the original legacy shape.
  ["00000000-0000-4000-8000-000000000002", A1, "oil", "Oil +1 qt",
    { date: "2026-10-02", quarts: 1, tach: 4141.6, notes: "Phillips 20W-50" }, "2026-10-02T15:06:00.000Z", 0, null, null, "pending", null],
  // Parked as a conflict by the old app; it goes back in as pending against the base it was made on.
  ["00000000-0000-4000-8000-000000000003", A1, "squawk.resolve", "Squawk resolved",
    { id: SQUAWK, resolution: "Replaced the bulb" }, "2026-10-03T09:00:00.000Z", 1, null, "2026-10-01T12:00:00.000Z", "conflict",
    JSON.stringify({ id: SQUAWK, updated_at: "2026-10-02T08:00:00.000Z" })],
  // Refused once by the server (a stale token refuses a whole batch); it is retried.
  ["00000000-0000-4000-8000-000000000004", A2, "mx_complete", "Annual marked done",
    { item_id: ITEM, date: "2026-10-04", hours: 4150.2, description: "Annual inspection", signature_name: "Sam Example", logbook_id: BOOK_AIRFRAME },
    "2026-10-04T18:30:00.000Z", 1, "HTTP 401", null, "failed", null],
  // Types the new app can't queue: kept as refused with the reason, never silently dropped.
  ["00000000-0000-4000-8000-000000000005", A1, "widget.frobnicate", "Something old", { id: "x" }, "2026-10-05T10:00:00.000Z", 0, null, null, "pending", null],
  ["00000000-0000-4000-8000-000000000006", A1, "page.extract", "Read page again", { pageId: "p" }, "2026-10-05T10:01:00.000Z", 0, null, null, "pending", null],
];

const CAPTURES = [
  ["00000000-0000-4000-8000-0000000000e1", A1, BOOK_AIRFRAME, 12, "2026-10-06T08:00:00.000Z", 1],
  ["00000000-0000-4000-8000-0000000000e2", A1, BOOK_AIRFRAME, 13, "2026-10-06T08:00:30.000Z", 1],
  ["00000000-0000-4000-8000-0000000000e3", A1, BOOK_ENGINE, null, "2026-10-06T08:05:00.000Z", 0],
];

function build(file, { v1 = false } = {}) {
  rmSync(file, { force: true });
  const db = new DatabaseSync(file);
  db.exec(v1
    ? SCHEMA.replace(/,\n  base[\s\S]*?retry_after TEXT\n\);/, "\n);")
    : SCHEMA);
  db.prepare("INSERT INTO sync_state (key, value) VALUES ('cursor', '9120'), ('mirror_version', '2')").run();
  if (!v1) db.prepare("INSERT INTO sync_state (key, value) VALUES ('queue_version', '2')").run();
  // The old mirror: ignored by the importer (the new app pulls from cursor 0, 05 §29.3 step 4).
  db.prepare("INSERT INTO records (table_name, id, data, seq) VALUES (?, ?, ?, ?)")
    .run("aircraft", A1, JSON.stringify({ id: A1, tail_number: "N000XX" }), 9100);
  if (v1) {
    const ins = db.prepare("INSERT INTO action_queue (id, aircraft_id, type, label, payload, created_at, attempts, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
    for (const a of ACTIONS.slice(0, 2)) ins.run(a[0], a[1], a[2], a[3], JSON.stringify(a[4]), a[5], a[6], a[7]);
  } else {
    const ins = db.prepare("INSERT INTO action_queue (id, aircraft_id, type, label, payload, created_at, attempts, error, base, status, server_row, retry_after) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)");
    for (const a of ACTIONS) ins.run(a[0], a[1], a[2], a[3], JSON.stringify(a[4]), a[5], a[6], a[7], a[8], a[9], a[10]);
    const cap = db.prepare("INSERT INTO capture_queue (id, aircraft_id, logbook_id, page_sequence, captured_at, is_handwritten, image, thumbnail) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
    for (const c of CAPTURES) cap.run(...c, JPEG, c[0].endsWith("e3") ? null : JPEG);
  }
  db.close();
}

build(join(here, "mytaillogSQLite.db"));
build(join(here, "mytaillogSQLite-v1.db"), { v1: true });

const uploads = join(here, "uploads");
rmSync(uploads, { recursive: true, force: true });
mkdirSync(uploads, { recursive: true });
const DOC = "00000000-0000-4000-8000-0000000000f1";
writeFileSync(join(uploads, `${DOC}.json`), JSON.stringify({
  id: DOC, aircraftId: A1, type: "registration", title: "Registration", fileName: "registration.pdf", mimeType: "application/pdf",
  bytes: 15, logEntryId: null, documentDate: null, queuedAt: "2026-10-06T09:00:00.000Z",
}));
writeFileSync(join(uploads, `${DOC}.b64`), Buffer.from("%PDF-1.4\n%%EOF\n").toString("base64"));
console.log("Wrote the Capacitor fixture to", here);
