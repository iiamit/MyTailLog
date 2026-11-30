// GRO-14: the Share hub's three hand-offs (For my IA, For a buyer, For my insurer or someone else). Each preset has a
// record-room link (the create form's include_* presets), a PDF and an evidence ZIP from the existing generators.
// The pure presets are checked here, and the ZIP route runs against the fake Supabase used by the authz matrix.
import "./helpers/route-harness";
import test, { describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { unzipSync, strFromU8 } from "fflate";
import { NextRequest } from "next/server";
import {
  HANDOFF_AUDIENCES,
  ROOM_PRESETS,
  documentInPreset,
  handoffFiles,
  handoffPreface,
  handoffs,
  isHandoffAudience,
  handoffSummaryOptions,
  presetEvidence,
} from "../src/lib/handoff";
import { PACKET_MAX_FILES, type PacketEvidence } from "../src/lib/annualPacket";
import { roomExpiry } from "../src/lib/recordRoom";
import { sessionCookie, setCookies } from "./helpers/route-harness";
import { A, BLOB, CANARY, USERS, buildWorld } from "./helpers/authz-world";
import type { DocumentType } from "../src/lib/database.types";

const ID = "a0000000-0000-4000-8000-000000000001";
const doc = (n: number, docType: DocumentType | null, available = true): PacketEvidence => ({
  id: `d0000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  kind: "document",
  label: `Doc ${n}`,
  available,
  href: `/api/document/${n}`,
  fileName: `documents/${n}.pdf`,
  docType,
});
const page = (n: number): PacketEvidence => ({
  id: `e0000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  kind: "page",
  label: `Airframe p. ${n}`,
  available: true,
  href: `/api/page/${n}/image`,
  fileName: `scans/${n}.jpg`,
});

describe("hand-off presets", () => {
  test("the hub offers exactly the three audiences, IA first", () => {
    assert.deepEqual([...HANDOFF_AUDIENCES], ["ia", "buyer", "insurer"]);
    assert.deepEqual(handoffs(ID, 4).map((h) => h.title), ["For my IA", "For a buyer", "For my insurer or someone else"]);
    assert.ok(isHandoffAudience("insurer"));
    assert.ok(!isHandoffAudience("other"), "other is a room audience for old links, not a hand-off");
    assert.ok(!isHandoffAudience("people"));
  });

  test("For my IA: line-ahead link with every logbook and scans; the annual packet is its PDF and ZIP", () => {
    const p = ROOM_PRESETS.ia;
    assert.deepEqual(p, { window: "line_ahead", summary: true, dossier: false, scans: true, squawks: true, books: true, ends: "annual" });
    const ia = handoffs(ID, 3)[0];
    assert.equal(ia.pdf.href, `/api/aircraft/${ID}/annual-packet?format=pdf`);
    assert.equal(ia.zip.href, `/aircraft/${ID}/maintenance/annual/packet`, "the owner picks the scans on the annual packet page");
    assert.equal(ia.zip.direct, false);
    assert.match(ia.line, /all 3 logbooks with scans/);
    assert.match(handoffs(ID, 1)[0].line, /all 1 logbook with scans/);
    assert.equal(documentInPreset("ia", "registration"), false);
    assert.deepEqual(presetEvidence("ia", [doc(1, "registration"), page(1)]), { chosen: [], omitted: 0, unavailable: 0 });
  });

  test("For a buyer: whole-life link with the dossier for 30 days; dossier PDF; every stored document but insurance in the ZIP", () => {
    assert.deepEqual(ROOM_PRESETS.buyer, { window: "whole_life", summary: true, dossier: true, scans: false, squawks: false, books: true, ends: "30" });
    const buyer = handoffs(ID, 2)[1];
    assert.equal(buyer.pdf.href, `/api/aircraft/${ID}/dossier`);
    assert.equal(buyer.zip.href, `/api/aircraft/${ID}/handoff?audience=buyer`);
    assert.equal(buyer.zip.direct, true);
    for (const t of ["form_337", "stc", "other", null] as const) assert.ok(documentInPreset("buyer", t), `buyer takes ${t}`);
    assert.ok(!documentInPreset("buyer", "insurance"), "the owner's insurance policy is not ticked or zipped for a buyer");
    assert.match(buyer.zip.detail, /except insurance/);
    const r = presetEvidence("buyer", [doc(1, "form_337"), doc(2, null), doc(3, "stc", false), page(1)]);
    assert.deepEqual(r.chosen.map((e) => e.label), ["Doc 1", "Doc 2"], "documents only; scans are not in a direct ZIP");
    assert.equal(r.unavailable, 1);
    assert.deepEqual(handoffFiles("buyer", "N734DM"), { pdf: "pre-buy-dossier.pdf", zip: "N734DM-buyer-evidence.zip" });
  });

  test("For my insurer: last-five-years link with the summary for 14 days, no logbooks; summary PDF; insurer documents", () => {
    assert.deepEqual(ROOM_PRESETS.insurer, { window: "last_5_years", summary: true, dossier: false, scans: false, squawks: false, books: false, ends: "14" });
    const insurer = handoffs(ID, 2)[2];
    assert.equal(insurer.pdf.href, `/api/aircraft/${ID}/summary`);
    assert.equal(insurer.zip.href, `/api/aircraft/${ID}/handoff?audience=insurer`);
    for (const t of ["registration", "airworthiness_cert", "weight_balance", "insurance"] as const) assert.ok(documentInPreset("insurer", t), t);
    for (const t of ["form_337", "stc", "poh_afm", "other", null] as const) assert.ok(!documentInPreset("insurer", t), `insurer skips ${t}`);
    const r = presetEvidence("insurer", [doc(1, "registration"), doc(2, "form_337"), doc(3, "insurance"), page(1)]);
    assert.deepEqual(r.chosen.map((e) => e.label), ["Doc 1", "Doc 3"]);
    assert.deepEqual(handoffFiles("insurer", "N 1/2"), { pdf: "maintenance-summary.pdf", zip: "N_1_2-insurer-evidence.zip" });
  });

  test("a hand-off's summary shows squawks only when its link would, and never who reported them", () => {
    assert.deepEqual(handoffSummaryOptions("buyer"), { includeSquawks: false, includeReporters: false });
    assert.deepEqual(handoffSummaryOptions("insurer"), { includeSquawks: false, includeReporters: false });
  });

  test("the link presets end where the record room's own presets do", () => {
    const now = new Date("2026-11-29T00:00:00Z");
    const days = (iso: string | { error: string }) => (typeof iso === "string" ? Math.round((Date.parse(iso) - now.getTime()) / 864e5) : NaN);
    assert.equal(days(roomExpiry({ audience: "buyer", days: null, expiresAt: null }, now, null)), Number(ROOM_PRESETS.buyer.ends));
    assert.equal(days(roomExpiry({ audience: "insurer", days: null, expiresAt: null }, now, null)), Number(ROOM_PRESETS.insurer.ends));
  });

  test("a direct ZIP takes at most the file limit and counts the rest", () => {
    const many = Array.from({ length: PACKET_MAX_FILES + 3 }, (_, i) => doc(i + 1, "other"));
    const r = presetEvidence("buyer", many);
    assert.equal(r.chosen.length, PACKET_MAX_FILES);
    assert.equal(r.omitted, 3);
  });

  test("the README preface says who it is for and what was left out", () => {
    const lines = handoffPreface("insurer", "N734DM", { included: 2, omitted: 1, unavailable: 1 });
    assert.match(lines[0], /N734DM: records for an insurer/);
    assert.match(lines[1], /maintenance-summary\.pdf is the maintenance summary\. 2 documents are in documents\//);
    assert.ok(lines.some((l) => /1 document left out/.test(l)));
    assert.ok(lines.some((l) => /1 document on file without a stored copy/.test(l)));
    assert.ok(lines.some((l) => /Logbook pages are not included/.test(l)));
    const none = handoffPreface("buyer", "N734DM", { included: 0, omitted: 0, unavailable: 0 });
    assert.deepEqual(none.slice(1), ["pre-buy-dossier.pdf is the pre-buy dossier. No documents are included."]);
  });
});

describe("GET /api/aircraft/[id]/handoff", () => {
  const env: Record<string, string | undefined> = {};
  before(() => {
    for (const [k, v] of Object.entries({ ENCRYPTION_KEY: "handoff-test-encryption-key-0123456789abcdef", NEXT_PUBLIC_SITE_URL: "http://localhost:3000" })) {
      env[k] = process.env[k];
      process.env[k] = v;
    }
  });
  after(() => {
    for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  });

  const DOCS = [
    { id: "a0000000-0000-4000-8000-000000000901", type: "registration", file_name: "reg.pdf" },
    { id: "a0000000-0000-4000-8000-000000000902", type: "form_337", file_name: "f337.pdf" },
    { id: "a0000000-0000-4000-8000-000000000903", type: "insurance", file_name: "policy.pdf" },
  ];

  /** A Form 337 on file with no stored copy: its label must not reach an insurer's (or anyone's) ZIP. */
  const UNSTORED = { id: "a0000000-0000-4000-8000-000000000904", type: "form_337", title: "UNSTORED-337 prop STC", file_name: "gone.pdf" };

  async function get(audience: string) {
    const db = buildWorld();
    for (const d of DOCS) {
      db.insert("document", { aircraft_id: A, title: d.file_name, storage_path: `${A}/docs/${d.file_name}`, mime_type: "application/pdf", created_at: "2026-11-01T00:00:00Z", ...d });
      db.blobs.set(`${A}/docs/${d.file_name}`, BLOB);
    }
    db.insert("document", { aircraft_id: A, storage_path: null, mime_type: "application/pdf", created_at: "2026-11-01T00:00:00Z", ...UNSTORED });
    db.install();
    try {
      setCookies([sessionCookie(USERS.owner)]);
      const { GET } = await import("../src/app/api/aircraft/[id]/handoff/route");
      const res = await GET(
        new NextRequest(`http://localhost:3000/api/aircraft/${A}/handoff?audience=${audience}`, { headers: { authorization: `Bearer ${USERS.owner.token}` } }),
        { params: Promise.resolve({ id: A }) },
      );
      const bytes = new Uint8Array(await res.arrayBuffer());
      return { res, bytes };
    } finally {
      db.uninstall();
      setCookies([]);
    }
  }

  test("the buyer ZIP holds the dossier PDF and every stored document except insurance", async () => {
    const { res, bytes } = await get("buyer");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-disposition") ?? "", /N1CANARY-buyer-evidence\.zip/);
    const files = unzipSync(bytes);
    const names = Object.keys(files);
    assert.ok(names.includes("pre-buy-dossier.pdf"));
    assert.ok(!names.includes("annual-summary.pdf"));
    assert.equal(strFromU8(files["pre-buy-dossier.pdf"].slice(0, 5)), "%PDF-");
    for (const d of DOCS.filter((x) => x.type !== "insurance")) assert.ok(names.some((n) => n.startsWith(`documents/${d.id}`)), `${d.file_name} in the buyer ZIP`);
    assert.ok(!names.some((n) => n.startsWith(`documents/${DOCS[2].id}`)), "no insurance policy for a buyer");
    assert.ok(!names.some((n) => n.startsWith("scans/")), "no page scans in a direct ZIP");
    assert.match(strFromU8(files["README.txt"]), /^N1CANARY: records for a buyer/);
  });

  test("the insurer ZIP holds the summary PDF and only the insurer's documents, and its index names nothing else", async () => {
    const { res, bytes } = await get("insurer");
    assert.equal(res.status, 200);
    const files = unzipSync(bytes);
    const names = Object.keys(files);
    assert.ok(names.includes("maintenance-summary.pdf"));
    assert.ok(names.some((n) => n.startsWith(`documents/${DOCS[0].id}`)), "registration");
    assert.ok(names.some((n) => n.startsWith(`documents/${DOCS[2].id}`)), "insurance");
    assert.ok(!names.some((n) => n.startsWith(`documents/${DOCS[1].id}`)), "no Form 337 for an insurer");
    const manifest = JSON.parse(strFromU8(files["manifest.json"])) as { selectedEvidence: { id: string }[]; audience: string };
    assert.equal(manifest.audience, "insurer");
    assert.deepEqual(manifest.selectedEvidence.map((e) => e.id).sort(), [DOCS[0].id, DOCS[2].id]);
    assert.doesNotMatch(strFromU8(files["README.txt"]), /f337\.pdf|p\. 1/);
  });

  test("neither hand-off ZIP carries the annual packet's text, open squawks or out-of-preset document names", async () => {
    for (const audience of ["insurer", "buyer"]) {
      const files = unzipSync((await get(audience)).bytes);
      for (const name of ["README.txt", "manifest.json"]) {
        const text = strFromU8(files[name]);
        assert.doesNotMatch(text, new RegExp(`${CANARY}-A squawk`), `${audience} ${name}: open squawk`);
        assert.doesNotMatch(text, /UNSTORED-337/, `${audience} ${name}: unavailable document label`);
        assert.doesNotMatch(text, /annual preparation packet|Unresolved before the annual|AD review details|Meter provenance/, `${audience} ${name}: annual text`);
        assert.doesNotMatch(text, /"warnings"|"directives"|"evidence"/, `${audience} ${name}: packet fields`);
      }
      assert.match(strFromU8(files["README.txt"]), /maintenance summary/);
      // The buyer's preset takes Form 337s, so the unstored one is counted (never named); an insurer's doesn't.
      if (audience === "buyer") assert.match(strFromU8(files["README.txt"]), /1 document on file without a stored copy/);
    }
  });

  test("the IA and unknown audiences are refused; the IA's ZIP is the annual packet", async () => {
    for (const audience of ["ia", "other", ""]) {
      const { res } = await get(audience);
      assert.equal(res.status, 400, audience);
    }
  });
});
