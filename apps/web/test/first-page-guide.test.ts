import { test } from "node:test";
import assert from "node:assert/strict";
import { firstPageGuide, type FirstPageEvidence } from "../src/lib/firstPageGuide";
import { v1ToV2, v2Rewrite } from "../src/lib/uiV2";

const empty: FirstPageEvidence = { confirmed: null, awaitingReview: null, unread: null };

test("one page starts before hours, without lowering the whole-book First read threshold", () => {
  const guide = firstPageGuide("a", empty);
  assert.equal(guide.state, "add");
  assert.equal(guide.href, "/aircraft/a/logbooks/add?book=airframe&capture=1");
  assert.equal(v2Rewrite(guide.href.split("?")[0]), "/v2/aircraft/a/logbooks/add");
  assert.equal(v1ToV2("/aircraft/a/start", new URLSearchParams()), "/aircraft/a/setup");
});

test("saved pages resume reading, including allowance and failed states; no duplicate upload", () => {
  for (const extraction_status of ["pending", "queued", "processing", "waiting_allowance", "failed"]) {
    const guide = firstPageGuide("a", { ...empty, unread: { id: "p", logbook_id: "engine", extraction_status } });
    assert.equal(guide.state, "read");
    assert.equal(guide.href, "/aircraft/a/logbooks/pages?vol=engine&page=p");
    assert.equal(guide.href.includes("add"), false);
    if (extraction_status === "waiting_allowance") assert.match(guide.detail, /waiting for reading allowance/);
    if (extraction_status === "failed") assert.match(guide.detail, /retry/);
  }
});

test("ready entries take precedence over another page being read, and resume the actual desk", () => {
  const guide = firstPageGuide("a", { ...empty, awaitingReview: { page_id: "ready" }, unread: { id: "p", logbook_id: "b", extraction_status: "processing" } });
  assert.equal(guide.state, "review");
  assert.equal(guide.href, "/aircraft/a/logbooks/review/ready");
  assert.equal(v2Rewrite(guide.href), `/v2${guide.href}`);
});

test("a reviewed scanned entry completes first value and opens the corresponding map stop", () => {
  const guide = firstPageGuide("a", { ...empty, confirmed: { id: "entry" }, awaitingReview: { page_id: "p" } });
  assert.equal(guide.state, "done");
  assert.equal(guide.href, "/aircraft/a/logbooks/map?stop=entry");
  assert.match(guide.detail, /paper logbook remains the legal record/);
});

test("classic design keeps working capture, review and timeline destinations", () => {
  assert.equal(firstPageGuide("a", empty, false).href, "/aircraft/a/capture");
  assert.equal(firstPageGuide("a", { ...empty, awaitingReview: { page_id: "p" } }, false).href, "/aircraft/a/pages/p/review");
  assert.equal(firstPageGuide("a", { ...empty, confirmed: { id: "e" } }, false).href, "/aircraft/a/timeline?entry=e");
});
