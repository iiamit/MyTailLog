import { test, expect } from "./fixtures";

// PEN-05: routes that look statically generated (/ads revalidates daily; /guides/<slug> has generateStaticParams)
// must still be rendered per request, so every script carries this response's CSP nonce. A prerendered page would
// ship a stale or missing nonce and strict-dynamic would block its scripts. The fixture fails the test on any
// securitypolicyviolation event in the browser.

test("statically generated pages carry this request's nonce on every script", async ({ page, request }) => {
  const index = await request.get("/guides");
  expect(index.status()).toBe(200);
  const slug = /href="\/guides\/([a-z0-9-]+)"/.exec(await index.text())?.[1];
  expect(slug, "the guides index links a guide").toBeTruthy();

  for (const path of ["/ads", `/guides/${slug}`]) {
    const res = await request.get(path);
    expect(res.status(), path).toBe(200);
    const csp = res.headers()["content-security-policy"] ?? "";
    const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
    expect(nonce, `${path}: ${csp}`).toBeTruthy();
    expect(csp).toContain("'strict-dynamic'");
    const html = await res.text();
    // Every executable script element: JSON-LD and other data blocks never run, so CSP doesn't apply to them.
    const scripts = [...html.matchAll(/<script\b([^>]*)>/gi)].map((m) => m[1]).filter((a) => !/type="application\/(ld\+)?json"/i.test(a));
    expect(scripts.length, path).toBeGreaterThan(0);
    for (const attrs of scripts) expect(attrs, `${path} script without this request's nonce`).toContain(`nonce="${nonce}"`);
    // A second request gets a fresh nonce: the page is not served from a prerendered copy.
    const again = await request.get(path);
    expect(/'nonce-([^']+)'/.exec(again.headers()["content-security-policy"] ?? "")?.[1], path).not.toBe(nonce);

    // And in a real browser, nothing is blocked (the fixture checks securitypolicyviolation events).
    await page.goto(path);
    await expect(page.locator("body")).toBeVisible();
  }
});
