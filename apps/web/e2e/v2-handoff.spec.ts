import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { unzipSync, strFromU8 } from "fflate";
import type { Page } from "@playwright/test";
import { test, expect, type ScratchAircraft } from "./fixtures";
import { chooseDesign } from "./design";

// GRO-14: the Share hub starts from the audience. Each hand-off (For my IA, For a buyer, For my insurer or someone
// else) makes a record-room link with that preset's contents, a PDF and an evidence ZIP from the existing generators;
// the annual packet is the IA's. One test per preset.

const admin = () => createClient(process.env.TEST_SUPABASE_URL!, process.env.TEST_SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
const BUCKET = process.env.LOGBOOK_STORAGE_BUCKET || "logbook-pages";
const PDF = new TextEncoder().encode("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");

/** A registration, a Form 337 and an insurance policy with stored files, so the presets have documents to tick and to zip. */
async function seedDocuments(scratch: ScratchAircraft) {
  const db = admin();
  const docs = [
    { id: randomUUID(), type: "registration", title: `E2E registration ${scratch.tail}` },
    { id: randomUUID(), type: "form_337", title: `E2E Form 337 ${scratch.tail}` },
    { id: randomUUID(), type: "insurance", title: `E2E insurance ${scratch.tail}` },
  ];
  const paths: string[] = [];
  for (const d of docs) {
    const path = `${scratch.id}/documents/${d.id}.pdf`;
    const { error: up } = await db.storage.from(BUCKET).upload(path, PDF, { contentType: "application/pdf", upsert: true });
    expect(up, "seed upload").toBeNull();
    paths.push(path);
    const { error } = await db.from("document").insert({
      id: d.id, aircraft_id: scratch.id, type: d.type, title: d.title, file_name: `${d.type}.pdf`,
      storage_path: path, mime_type: "application/pdf", size_bytes: PDF.length,
    });
    expect(error, "seed document").toBeNull();
  }
  return { docs, cleanup: () => db.storage.from(BUCKET).remove(paths) };
}

const card = (page: Page, audience: string) => page.locator(`[data-handoff="${audience}"]`);

async function makeLink(page: Page, audience: string, label: string) {
  await card(page, audience).getByRole("link", { name: /^Make a link/ }).click();
  await expect(page).toHaveURL(new RegExp(`audience=${audience}`));
  await page.getByLabel("For", { exact: true }).fill(label);
}

async function roomFor(scratch: ScratchAircraft, label: string) {
  let row: Record<string, unknown> | null = null;
  await expect
    .poll(async () => {
      row = (await admin().from("record_room").select("*").eq("aircraft_id", scratch.id).eq("label", label).maybeSingle()).data;
      return !!row;
    }, { timeout: 15_000 })
    .toBe(true);
  return row! as { audience: string; map_window: string; include_summary: boolean; include_dossier: boolean; include_scans: boolean; logbook_ids: string[]; document_ids: string[] };
}

async function pdfOk(page: Page, href: string | null) {
  expect(href).toBeTruthy();
  const res = await page.request.get(href!);
  expect(res.status(), href!).toBe(200);
  expect(res.headers()["content-type"]).toContain("application/pdf");
}

async function zipFiles(page: Page, href: string | null) {
  expect(href).toBeTruthy();
  const res = await page.request.get(href!);
  expect(res.status(), href!).toBe(200);
  expect(res.headers()["content-type"]).toContain("application/zip");
  return unzipSync(new Uint8Array(await res.body()));
}

test("hand-off: For my IA links the annual packet and makes a line-ahead link with every logbook and scans", async ({ page, scratch }) => {
  test.setTimeout(90_000);
  await chooseDesign(page, "v2", `${scratch.path}/share`);
  const ia = card(page, "ia");
  await expect(ia.getByRole("heading", { name: "For my IA" })).toBeVisible();
  await pdfOk(page, await ia.getByRole("link", { name: /Annual packet PDF/ }).getAttribute("href"));

  await ia.getByRole("link", { name: /Annual packet with evidence/ }).click();
  await expect(page).toHaveURL(new RegExp(`${scratch.path}/maintenance/annual/packet$`));

  await page.goto(`${scratch.path}/share`);
  const label = `E2E IA ${scratch.tail}`;
  await makeLink(page, "ia", label);
  await expect(page.getByRole("radio", { name: "The line ahead to the annual" })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: /^Page scans/ })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: /^Pre-buy dossier/ })).not.toBeChecked();
  await page.getByRole("button", { name: "Make the link" }).click();
  await expect(page.getByText("Link made. Copy it and send it yourself.")).toBeVisible();

  const room = await roomFor(scratch, label);
  expect(room).toMatchObject({ audience: "ia", map_window: "line_ahead", include_summary: true, include_dossier: false, include_scans: true });
  expect(room.logbook_ids).toHaveLength(5);
});

test("hand-off: For a buyer gives the dossier PDF, a ZIP with every document but insurance and a whole-life link", async ({ page, scratch }) => {
  test.setTimeout(90_000);
  const seeded = await seedDocuments(scratch);
  try {
    await chooseDesign(page, "v2", `${scratch.path}/share`);
    const buyer = card(page, "buyer");
    await expect(buyer.getByRole("heading", { name: "For a buyer" })).toBeVisible();
    await pdfOk(page, await buyer.getByRole("link", { name: /Pre-buy dossier PDF/ }).getAttribute("href"));

    const files = await zipFiles(page, await buyer.getByRole("link", { name: /Evidence ZIP/ }).getAttribute("href"));
    expect(Object.keys(files)).toContain("pre-buy-dossier.pdf");
    const [registration, form337, insurance] = seeded.docs;
    for (const d of [registration, form337]) expect(Object.keys(files).some((n) => n.startsWith(`documents/${d.id}`)), d.type).toBe(true);
    expect(Object.keys(files).some((n) => n.startsWith(`documents/${insurance.id}`)), "no insurance policy for a buyer").toBe(false);
    expect(strFromU8(files["README.txt"])).toContain(`${scratch.tail}: records for a buyer`);
    expect(strFromU8(files["README.txt"])).not.toContain("annual preparation packet");

    const label = `E2E buyer ${scratch.tail}`;
    await makeLink(page, "buyer", label);
    await expect(page.getByRole("radio", { name: "The whole-life map" })).toBeChecked();
    await expect(page.getByRole("checkbox", { name: /^Pre-buy dossier/ })).toBeChecked();
    for (const d of [registration, form337]) await expect(page.getByRole("checkbox", { name: new RegExp(d.title) })).toBeChecked();
    await expect(page.getByRole("checkbox", { name: new RegExp(insurance.title) })).not.toBeChecked();
    await page.getByRole("button", { name: "Make the link" }).click();
    await expect(page.getByText("Link made. Copy it and send it yourself.")).toBeVisible();

    const room = await roomFor(scratch, label);
    expect(room).toMatchObject({ audience: "buyer", map_window: "whole_life", include_dossier: true, include_scans: false });
    expect(room.logbook_ids).toHaveLength(5);
    expect([...room.document_ids].sort()).toEqual([registration.id, form337.id].sort());
  } finally {
    await seeded.cleanup();
  }
});

test("hand-off: For my insurer gives the summary PDF, a ZIP with the insurer's documents and a five-year link", async ({ page, scratch }) => {
  test.setTimeout(90_000);
  const seeded = await seedDocuments(scratch);
  const [registration, form337, insurance] = seeded.docs;
  try {
    await chooseDesign(page, "v2", `${scratch.path}/share`);
    const insurer = card(page, "insurer");
    await expect(insurer.getByRole("heading", { name: "For my insurer or someone else" })).toBeVisible();
    await pdfOk(page, await insurer.getByRole("link", { name: /Maintenance summary PDF/ }).getAttribute("href"));

    const files = await zipFiles(page, await insurer.getByRole("link", { name: /Evidence ZIP/ }).getAttribute("href"));
    const names = Object.keys(files);
    expect(names).toContain("maintenance-summary.pdf");
    expect(names.some((n) => n.startsWith(`documents/${registration.id}`)), "registration").toBe(true);
    expect(names.some((n) => n.startsWith(`documents/${insurance.id}`)), "insurance").toBe(true);
    expect(names.some((n) => n.startsWith(`documents/${form337.id}`)), "no Form 337 for an insurer").toBe(false);
    const readme = strFromU8(files["README.txt"]);
    expect(readme).toContain(`${scratch.tail}: records for an insurer`);
    expect(readme).not.toContain(form337.title);
    expect(readme).not.toContain("Unresolved before the annual");

    const label = `E2E insurer ${scratch.tail}`;
    await makeLink(page, "insurer", label);
    await expect(page.getByRole("radio", { name: "The last five years" })).toBeChecked();
    await expect(page.getByRole("checkbox", { name: new RegExp(registration.title) })).toBeChecked();
    await expect(page.getByRole("checkbox", { name: new RegExp(form337.title) })).not.toBeChecked();
    await page.getByRole("button", { name: "Make the link" }).click();
    await expect(page.getByText("Link made. Copy it and send it yourself.")).toBeVisible();

    const room = await roomFor(scratch, label);
    expect(room).toMatchObject({ audience: "insurer", map_window: "last_5_years", include_summary: true, include_dossier: false });
    expect(room.logbook_ids).toEqual([]);
    expect([...room.document_ids].sort()).toEqual([registration.id, insurance.id].sort());
  } finally {
    await seeded.cleanup();
  }
});
