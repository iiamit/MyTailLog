import { randomUUID } from "node:crypto";
import { readFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { test, expect } from "./fixtures";
import { chooseDesign } from "./design";

test("Form 337 PDF reading reaches the real worker in the production build", async ({ page, scratch }) => {
  // A full checkout can hide missing deployment dependencies, so check the production reader's trace too.
  const trace = JSON.parse(await readFile(".next/server/app/api/cron/reader/route.js.nft.json", "utf8"));
  expect(trace.files).toEqual(expect.arrayContaining([
    expect.stringMatching(/pdfjs-dist\/legacy\/build\/pdf\.mjs$/),
    expect.stringMatching(/pdfjs-dist\/legacy\/build\/pdf\.worker\.mjs$/),
    expect.stringMatching(/@napi-rs\/canvas\/index\.js$/),
    expect.stringMatching(/@napi-rs\/canvas[^/]*\/.*\.node$/),
  ]));
  const bytes = await readFile("e2e/fixtures/blank.pdf");
  const ids: string[] = [];
  for (const title of ["Blank front", "Blank continuation"]) {
    const uploaded = await page.request.post(`/api/aircraft/${scratch.id}/documents`, { multipart: {
      file: { name: `${title}.pdf`, mimeType: "application/pdf", buffer: bytes }, type: "other", title,
    } });
    expect(uploaded.ok(), await uploaded.text()).toBeTruthy();
    ids.push((await uploaded.json()).document.id);
  }
  const endpoint = `/api/document/${ids[0]}/analysis`;
  const queued = await page.request.post(endpoint, { data: { action: "start", documents: ids } });
  expect(queued.status(), await queued.text()).toBe(202);
  await expect.poll(async () => {
    const response = await page.request.get(endpoint);
    expect(response.ok(), await response.text()).toBeTruthy();
    const { analysis } = await response.json();
    return { state: analysis?.state, error: analysis?.error };
  }, { timeout: 20_000 }).toEqual({ state: "ready", error: null });
  const { analysis } = await (await page.request.get(endpoint)).json();
  expect(analysis.result.page_count).toBe(2);
  expect(analysis.result.source_pages).toEqual(ids.map(document_id => ({ document_id, page: 1 })));
  expect(analysis.result.forms).toEqual([]);
  for (const id of ids) {
    const original = await page.request.get(`/api/document/${id}`);
    expect(original.ok()).toBeTruthy();
    expect(await original.body()).toEqual(bytes);
  }
});

// Browser review is deterministic; the worker/provider and database fences are tested separately.
// The original is a real upload and download through the application's storage path.
test("Form 337 review keeps edits on conflict, cites source pages, and preserves the original", async ({ page, scratch }) => {
  const bytes = await readFile("e2e/fixtures/blank.pdf");
  const uploaded = await page.request.post(`/api/aircraft/${scratch.id}/documents`, { multipart: {
    file: { name: "form-337.pdf", mimeType: "application/pdf", buffer: bytes }, type: "other", title: "Form 337 instrument installation",
  } });
  expect(uploaded.ok(), await uploaded.text()).toBeTruthy();
  const document = (await uploaded.json()).document;
  const base = `/api/document/${document.id}/analysis`;
  const finding = { id: "synthetic-installation", kind: "equipment_install", event_date: "2020-04-10", title: "GI-275 installation",
    description: "Installed Garmin GI-275 as documented.", citations: [{ document_id: document.id, page: 1, quote: "Installed Garmin GI-275." }] };
  const ready = { id: randomUUID(), revision: 1, state: "ready", error: null, source_document_ids: [document.id], reviewed_findings: {} as Record<string, { decision: string }>, result: {
    schema_version: 1, page_count: 1, warnings: [], source_pages: [{ document_id: document.id, page: 1 }], findings: [finding],
    forms: [{ id: "synthetic-form", pages: [1], tail_number: scratch.tail, aircraft_serial: null, unit: "Airframe", work_type: "alteration",
      completion_date: "2020-04-10", approval_date: "2020-04-11", approval_status: "approved", amended: false, amends_date: null,
      summary: "Instrument installation.", findings: [], warnings: [] }],
  } };
  let analysis: unknown = null;
  let failReview = true;
  const events: unknown[] = [];
  const entryId = randomUUID();
  await page.route(`**${base}`, async route => {
    if (route.request().method() === "POST") {
      expect(route.request().postDataJSON()).toMatchObject({ action: "start", documents: [document.id] });
      analysis = ready;
      await route.fulfill({ status: 202, json: { analysis: { ...ready, state: "queued", result: null } } });
    } else await route.fulfill({ json: { analysis, events, canEdit: true, entries: [{ id: entryId, entry_date: "2020-04-10", title: "Existing instrument work" }], components: [] } });
  });
  await page.route(`**${base}/review`, async route => {
    if (failReview) {
      expect(route.request().postDataJSON().reviews[0]).not.toHaveProperty("component_effect");
      failReview = false;
      await route.fulfill({ status: 409, json: { error: "This finding changed. Reload it before saving." } });
      return;
    }
    const body = route.request().postDataJSON();
    expect(body.revision).toBe(1);
    expect(body.reviews[0]).toMatchObject({ finding_id: finding.id, decision: "accept", event: {
      title: "Reviewed instrument installation", event_date: "2020-04-10", citations: finding.citations, log_entry_id: entryId,
    } });
    expect(body.reviews[0].component_effect).toMatchObject({ action: "install", name: "GI-275 indicator", component_kind: "accessory", category: "avionics", make: "Garmin" });
    ready.reviewed_findings[finding.id] = { decision: "accept" };
    events.push({ id: randomUUID(), ...body.reviews[0].event });
    await route.fulfill({ json: { analysis: ready } });
  });
  await chooseDesign(page, "v2", `${scratch.path}/documents?doc=${document.id}`);
  await expect(page.getByRole("heading", { name: "Read Form 337s" })).toBeVisible();
  await page.getByRole("button", { name: "Read document", exact: true }).click();
  await page.getByRole("button", { name: "Refresh status", exact: true }).click();
  const review = page.getByRole("form", { name: "GI-275 installation" });
  await expect(review.getByRole("link", { name: "Source PDF page 1" })).toHaveAttribute("href", `/api/document/${document.id}#page=1`);
  if (process.env.FORM337_SCREENSHOT_DIR) {
    await mkdir(process.env.FORM337_SCREENSHOT_DIR, { recursive: true });
    for (const [name, width, height] of [["desktop", 1440, 1000], ["phone", 390, 844], ["tablet", 1024, 768]] as const) {
      await page.setViewportSize({ width, height });
      const showSource = page.getByRole("button", { name: "Show page", exact: true });
      if (await showSource.isVisible()) await showSource.click();
      await expect(review).toBeVisible();
      await review.getByRole("heading").scrollIntoViewIfNeeded();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name}: no horizontal page overflow`).toBeTruthy();
      await page.screenshot({ path: join(process.env.FORM337_SCREENSHOT_DIR, `form337-${name}.png`), fullPage: true });
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
  }
  await review.getByLabel("Historical change").fill("Reviewed instrument installation");
  await review.getByRole("button", { name: "Add to history" }).click();
  await expect(review.getByRole("alert")).toContainText("Your edits have been retained");
  await expect(review.getByLabel("Historical change")).toHaveValue("Reviewed instrument installation");
  await review.getByLabel("Same work already recorded in a logbook?").selectOption(entryId);
  await expect(review.getByLabel("Also update the installed equipment list")).not.toBeChecked();
  await review.getByLabel("Also update the installed equipment list").check();
  await review.getByLabel("Equipment name", { exact: true }).fill("GI-275 indicator");
  await review.getByLabel("This record represents").selectOption("accessory");
  await review.getByLabel("Category", { exact: true }).selectOption("avionics");
  await review.getByLabel("Manufacturer", { exact: true }).fill("Garmin");
  if (process.env.FORM337_SCREENSHOT_DIR) {
    await page.setViewportSize({ width: 390, height: 844 });
    const showSource = page.getByRole("button", { name: "Show page", exact: true });
    if (await showSource.isVisible()) await showSource.click();
    await review.getByLabel("Also update the installed equipment list").scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
    await page.screenshot({ path: join(process.env.FORM337_SCREENSHOT_DIR, "form337-phone-equipment.png"), fullPage: true });
  }
  await review.getByRole("button", { name: "Add to history" }).click();
  await expect(review).toContainText("Reviewed: added to history");
  await expect(page.getByRole("heading", { name: "Reviewed document history" })).toBeVisible();
  const original = await page.request.get(`/api/document/${document.id}`);
  expect(original.ok()).toBeTruthy();
  expect(await original.body()).toEqual(bytes);
});

test("Form 337 grouped cancellation preserves sources and actual review is idempotent", async ({ page, scratch }) => {
  const { createClient } = await import("@supabase/supabase-js");
  const admin = createClient(process.env.TEST_SUPABASE_URL!, process.env.TEST_SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const bytes = await readFile("e2e/fixtures/blank.pdf");
  const ids: string[] = [];
  const sourceRows: Record<string, unknown>[] = [];
  for (const title of ["Form front", "Work continuation"]) {
    const response = await page.request.post(`/api/aircraft/${scratch.id}/documents`, { multipart: {
      file: { name: `${title}.pdf`, mimeType: "application/pdf", buffer: bytes }, type: "other", title,
    } });
    expect(response.ok(), await response.text()).toBeTruthy();
    const source = (await response.json()).document; ids.push(source.id); sourceRows.push(source);
  }
  const analysisId = randomUUID();
  const { error: seedError } = await admin.from("document_analysis").insert({ id: analysisId, aircraft_id: scratch.id,
    source_document_id: ids[0], source_document_ids: ids, source_snapshot: sourceRows, state: "processing", revision: 1, lease_token: randomUUID(), processing_until: new Date(Date.now() + 300_000).toISOString() });
  expect(seedError).toBeNull();
  // An older client may send only the file it opened when cancelling a grouped read.
  const cancelled = await page.request.post(`/api/document/${ids[1]}/analysis`, { data: { action: "cancel", revision: 1, documents: [ids[1]] } });
  expect(cancelled.ok(), await cancelled.text()).toBeTruthy();
  const read = (await cancelled.json()).analysis;
  expect(read.state).toBe("cancelled"); expect(read.source_document_ids).toEqual(ids);
  const stale = await page.request.post(`/api/document/${ids[0]}/analysis`, { data: { action: "cancel", revision: 1 } });
  expect(stale.status()).toBe(409);

  const finding = { id: "verified-fixture", kind: "alteration", event_date: "2020-04-10", title: "Documented instrument installation", description: "Synthetic Form 337 finding",
    citations: [{ document_id: ids[1], page: 1, quote: "Installed instrument." }] };
  const { error: readyError } = await admin.from("document_analysis").update({ state: "ready", source_hash: "a".repeat(64), result: { findings: [finding], source_pages: ids.map(document_id => ({ document_id, page: 1 })) }, reviewed_findings: {} }).eq("id", analysisId);
  expect(readyError).toBeNull();
  const body = { revision: read.revision, reviews: [{ finding_id: finding.id, decision: "accept", event: { kind: finding.kind, event_date: finding.event_date, title: finding.title, description: finding.description, citations: finding.citations } }] };
  for (let attempt = 0; attempt < 2; attempt++) {
    const accepted = await page.request.post(`/api/document/${ids[1]}/analysis/review`, { data: body });
    expect(accepted.ok(), await accepted.text()).toBeTruthy();
  }
  const { data: events, error: eventError } = await admin.from("aircraft_event").select("id,event_date,source_document_ids").eq("analysis_id", analysisId);
  expect(eventError).toBeNull(); expect(events).toHaveLength(1); expect(events![0].source_document_ids).toEqual(ids);
  for (const id of ids) {
    const original = await page.request.get(`/api/document/${id}`);
    expect(original.ok()).toBeTruthy(); expect(await original.body()).toEqual(bytes);
  }
});

test("Form 337 reread omits deleted continuation files and retains reviewed evidence", async ({ page, scratch }) => {
  const bytes = await readFile("e2e/fixtures/blank.pdf");
  const upload = await page.request.post(`/api/aircraft/${scratch.id}/documents`, { multipart: {
    file: { name: "remaining-form.pdf", mimeType: "application/pdf", buffer: bytes }, type: "other", title: "Remaining form",
  } });
  expect(upload.ok()).toBeTruthy();
  const document = (await upload.json()).document;
  const deleted = randomUUID();
  const base = `/api/document/${document.id}/analysis`;
  let analysis = { id: randomUUID(), revision: 1, state: "ready", error: null, source_document_ids: [deleted, document.id, deleted, document.id], reviewed_findings: {}, result: null };
  const events = [{ id: randomUUID(), title: "Previously reviewed alteration", event_date: "2020-04-10", description: "Evidence retained after deletion.",
    citations: [{ document_id: deleted, page: 2, quote: "Installed instrument." }] }];
  let reread = false;
  await page.route(`**${base}`, async route => {
    if (route.request().method() === "POST") {
      expect(route.request().postDataJSON()).toEqual({ action: "reread", revision: 1, documents: [document.id] });
      reread = true;
      analysis = { ...analysis, revision: 2, state: "queued", source_document_ids: [document.id] };
      await route.fulfill({ json: { analysis } });
    } else await route.fulfill({ json: { analysis, events, entries: [], components: [], canEdit: true } });
  });
  await chooseDesign(page, "v2", `${scratch.path}/documents?doc=${document.id}`);
  await expect(page.getByRole("heading", { name: "Reviewed document history" })).toBeVisible();
  await expect(page.getByText("Source document deleted · PDF page 2")).toBeVisible();
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await page.getByRole("button", { name: "Read again", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Queued for reading" })).toBeVisible();
  expect(reread).toBeTruthy();
  await expect(page.getByText("Previously reviewed alteration", { exact: false })).toBeVisible();
  await expect(page.getByText("Source document deleted · PDF page 2")).toBeVisible();
  const original = await page.request.get(`/api/document/${document.id}`);
  expect(await original.body()).toEqual(bytes);
});
