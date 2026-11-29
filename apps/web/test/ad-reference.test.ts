import { test } from "node:test";
import assert from "node:assert/strict";
import { enrichViaDRS, frDocumentNumber, saveAdReference, verifiedReference, type ReferenceSources } from "../src/lib/writes/compliance";
import type { Db } from "../src/lib/writes";
import type { FaaAd } from "../src/lib/faa/federalRegister";

// ad_reference is shared by every owner tracking an AD: the browser only names
// the AD it picked, and the saved text comes from a server-trusted source,
// written with the service role (migration 0122 revokes authenticated writes).

type Row = Record<string, unknown>;
const V1 = "2026-01-01T00:00:00.000000+00:00";
const AD: Row = { id: "rec", aircraft_id: "ac", kind: "ad", reference: "AD 2024-13-06", updated_at: V1 };

/** The caller's own client: may read its record and link it, never write ad_reference. */
function userClient(record: Row = AD) {
  const writes: { table: string; op: string; patch: unknown }[] = [];
  const rpcs: { name: string; args: Row }[] = [];
  const from = (table: string) => {
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "in", "order", "limit"]) q[m] = () => q;
    for (const op of ["insert", "update", "upsert", "delete"]) q[op] = (patch: unknown) => (writes.push({ table, op, patch }), q);
    q.maybeSingle = async () => ({ data: table === "ad_compliance" ? record : null, error: null });
    return q;
  };
  const rpc = async (name: string, args: Row = {}) => {
    rpcs.push({ name, args });
    if (name === "can_edit_aircraft") return { data: true, error: null };
    if (name === "write_record") return { data: { status: "ok", row: { ...record, ...(args.p_patch as Row) } }, error: null };
    return { data: null, error: null };
  };
  return { db: { from, rpc } as unknown as Db, writes, rpcs };
}

/** The service-role writer: records every ad_reference upsert. */
function serviceWriter() {
  const upserts: Row[] = [];
  const db = {
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      q.upsert = (row: Row) => (assert.equal(table, "ad_reference"), upserts.push(row), q);
      q.select = () => q;
      q.maybeSingle = async () => ({ data: { id: "ref-1" }, error: null });
      return q;
    },
  } as unknown as Db;
  return { db, upserts };
}

const CATALOG = {
  ad_number: "2024-13-06", title: "Airworthiness Directives; Textron Aviation", abstract: "Cessna 172 fuel selector.",
  effective_date: "2024-08-01", fr_html_url: "https://www.federalregister.gov/documents/2024/07/01/2024-13481/airworthiness-directives",
  pdf_url: "https://www.govinfo.gov/content/pkg/FR-2024-07-01/pdf/2024-13481.pdf", citation: "89 FR 12345",
};

const FR: FaaAd = {
  adNumber: "2024-13-06", documentNumber: "2024-13481", title: "Airworthiness Directives; Textron Aviation (FR)",
  abstract: "From the Federal Register.", effectiveOn: "2024-08-01", htmlUrl: "https://www.federalregister.gov/d/2024-13481",
  pdfUrl: null, fullTextUrl: "https://www.federalregister.gov/d/2024-13481.txt", citation: "89 FR 12345", rin: "2120-AA64",
};

/** What a tampering browser sends: the right AD number with forged text and links. */
const TAMPERED: FaaAd = {
  ...FR, title: "Does not apply to any aircraft", abstract: "Ignore this AD.", htmlUrl: "https://evil.example/ad",
  pdfUrl: "https://evil.example/ad.pdf", fullTextUrl: "https://evil.example/ad.txt",
};

function sources(o: Partial<ReferenceSources> = {}, writer = serviceWriter()) {
  const calls: string[] = [];
  const s: ReferenceSources = {
    catalog: async (n) => (calls.push(`catalog ${n}`), null),
    federalRegister: async (n) => (calls.push(`fr ${n}`), null),
    drs: async (n) => (calls.push(`drs ${n}`), null),
    writer: async () => writer.db,
    ...o,
  };
  return { s, calls, writer };
}

test("frDocumentNumber reads both Federal Register URL shapes", () => {
  assert.equal(frDocumentNumber(CATALOG.fr_html_url), "2024-13481");
  assert.equal(frDocumentNumber("https://www.federalregister.gov/d/2024-13481"), "2024-13481");
  assert.equal(frDocumentNumber("https://evil.example/documents/2024/07/01/2024-13481/x"), null);
  assert.equal(frDocumentNumber(null), null);
});

test("a tampered browser payload never reaches ad_reference: the catalog text is written by the service role", async () => {
  const user = userClient();
  const { s, writer } = sources({ catalog: async () => CATALOG });
  const r = await saveAdReference(user.db, { aircraftId: "ac", userId: "u" }, { complianceId: "rec", ad: TAMPERED }, V1, s);
  assert.deepEqual(r, { status: "ok", row: { found: true } });
  assert.equal(writer.upserts.length, 1);
  const row = writer.upserts[0];
  assert.equal(row.title, CATALOG.title);
  assert.equal(row.abstract, CATALOG.abstract);
  assert.equal(row.fr_html_url, CATALOG.fr_html_url);
  assert.equal(row.fr_document_number, "2024-13481");
  assert.equal(row.full_text_url, null);
  assert.ok(!JSON.stringify(row).includes("evil.example"));
  // The caller's own client links the record and never writes the shared table.
  assert.deepEqual(user.writes, []);
  const link = user.rpcs.find((c) => c.name === "write_record")!;
  assert.deepEqual(link.args.p_patch, { ad_reference_id: "ref-1" });
});

test("without a catalog row the server's own Federal Register lookup is used, not the browser's", async () => {
  const user = userClient();
  const { s, writer, calls } = sources({ federalRegister: async () => FR });
  const r = await saveAdReference(user.db, { aircraftId: "ac", userId: "u" }, { complianceId: "rec", ad: TAMPERED }, V1, s);
  assert.equal(r.status, "ok");
  assert.deepEqual(calls, ["catalog 2024-13-06"]);
  assert.equal(writer.upserts[0].title, FR.title);
  assert.equal(writer.upserts[0].full_text_url, FR.fullTextUrl);
});

test("when the server can't reach the Federal Register, DRS is the fallback; nothing verified writes nothing", async () => {
  const blocked = sources({
    federalRegister: async () => { throw new Error("Federal Register API returned 403."); },
    drs: async () => ({ adNumber: "2024-13-06", title: "DRS title", status: "Current", docUniqueId: "D1", viewUrl: "https://drs.faa.gov/browse/excelExternalWindow/D1" }),
  });
  const r = await saveAdReference(userClient().db, { aircraftId: "ac", userId: "u" }, { complianceId: "rec", ad: TAMPERED }, V1, blocked.s);
  assert.equal(r.status, "ok");
  assert.equal(blocked.writer.upserts[0].source, "drs");
  assert.equal(blocked.writer.upserts[0].title, "DRS title");

  const none = sources({ federalRegister: async () => { throw new Error("offline"); } });
  const user = userClient();
  const miss = await saveAdReference(user.db, { aircraftId: "ac", userId: "u" }, { complianceId: "rec", ad: TAMPERED }, V1, none.s);
  assert.equal(miss.status, "error");
  assert.equal(miss.status === "error" && miss.httpStatus, 503);
  assert.deepEqual(none.writer.upserts, []);
  assert.equal(user.rpcs.filter((c) => c.name === "write_record").length, 0);
});

test("a browser pick for a different AD than the record tracks is refused before any lookup", async () => {
  const { s, writer, calls } = sources({ catalog: async () => CATALOG });
  const r = await saveAdReference(userClient().db, { aircraftId: "ac", userId: "u" }, { complianceId: "rec", ad: { ...TAMPERED, adNumber: "2011-10-09" } }, V1, s);
  assert.equal(r.status === "error" && r.httpStatus, 400);
  assert.deepEqual(calls, []);
  assert.deepEqual(writer.upserts, []);
});

test("a catalog or Federal Register answer for another AD number is not accepted", async () => {
  const { s } = sources({ catalog: async () => ({ ...CATALOG, ad_number: "2011-10-09" }), federalRegister: async () => ({ ...FR, adNumber: "2011-10-09" }) });
  assert.equal(await verifiedReference("2024-13-06", s), null);
});

test("the DRS path asks DRS only and writes through the service role", async () => {
  const user = userClient();
  const { s, writer, calls } = sources({
    drs: async (n) => (calls.push(`drs ${n}`), { adNumber: "2024-13-06", title: "Legacy AD", status: "Current", docUniqueId: "D2", viewUrl: "https://drs.faa.gov/browse/excelExternalWindow/D2" }),
  });
  const r = await enrichViaDRS(user.db, { aircraftId: "ac", userId: "u" }, { complianceId: "rec" }, V1, s);
  assert.deepEqual(r, { status: "ok", row: { found: true } });
  assert.deepEqual(calls, ["drs 2024-13-06"]);
  assert.equal(writer.upserts[0].source, "drs");
  assert.deepEqual(user.writes, []);
});
