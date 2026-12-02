import { readFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { test, expect } from "./fixtures";
import { chooseDesign } from "./design";

// A white scan must never become the background of the document actions.
for (const format of ["image", "PDF"] as const) {
  test(`new design: ${format} document actions stay readable outside the preview`, async ({ page, scratch }) => {
    test.setTimeout(90_000);
    const bytes = format === "PDF" ? await readFile("e2e/fixtures/blank.pdf")
      : await sharp({ create: { width: 1200, height: 1800, channels: 3, background: "white" } }).png().toBuffer();
    const title = `White ${format} scan`;
    const upload = await page.request.post(`/api/aircraft/${scratch.id}/documents`, { multipart: {
      file: { name: format === "PDF" ? "white.pdf" : "white.png", mimeType: format === "PDF" ? "application/pdf" : "image/png", buffer: bytes },
      type: "other", title,
    } });
    expect(upload.ok(), await upload.text()).toBeTruthy();
    const document = (await upload.json()).document;
    await page.emulateMedia({ reducedMotion: "reduce" });
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      for (const [size, width, height] of [["desktop", 1440, 1000], ["phone", 320, 740], ["landscape", 844, 390]] as const) {
        await page.setViewportSize({ width, height });
        await chooseDesign(page, "v2", `${scratch.path}/documents?doc=${document.id}`);
        const show = page.getByRole("button", { name: "Show page", exact: true });
        if (width < 1280) {
          await expect(show).toBeVisible();
          await expect(show).toHaveAttribute("aria-expanded", /true|false/);
          if (await show.getAttribute("aria-expanded") === "false") await show.click();
        }
        const mat = page.locator("#source-mat");
        const download = mat.getByRole("link", { name: "Download", exact: true });
        const open = mat.getByRole("link", { name: "Open in a new tab", exact: true });
        const preview = format === "PDF" ? mat.locator(`iframe[title="${title}"]`) : mat.getByRole("img", { name: title, exact: true });
        await expect(download).toBeVisible();
        await expect(download).toHaveAttribute("href", `/api/document/${document.id}?download`);
        await expect(open).toHaveAttribute("href", `/api/document/${document.id}`);
        await expect(open).toHaveAttribute("target", "_blank");
        await expect(preview).toBeAttached();
        if (format === "image") await expect.poll(() => preview.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(1200);
        const actions = mat.getByRole("group", { name: "Document actions", exact: true });
        await expect(actions).toHaveCSS("background-color", /rgb/);
        expect(await actions.evaluate(el => getComputedStyle(el).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
        for (const link of [download, open]) expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        const actionBox = (await actions.boundingBox())!;
        const viewport = format === "PDF" ? preview : mat.locator("[data-zoom]");
        const previewBox = (await viewport.boundingBox())!;
        expect(actionBox.y + actionBox.height, `${colorScheme} ${size}: actions precede the scan without overlapping it`).toBeLessThanOrEqual(previewBox.y);
        const metadataBox = (await mat.getByText(/^Category:/).boundingBox())!;
        expect(previewBox.y + previewBox.height, `${colorScheme} ${size}: preview does not cover document metadata`).toBeLessThanOrEqual(metadataBox.y + 1);
        const contrast = await download.evaluate(el => {
          const rgb = (value: string) => value.match(/[\d.]+/g)!.slice(0, 3).map(Number);
          const luminance = (values: number[]) => values.map(v => { const s = v / 255; return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4; }).reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
          let background = "rgba(0, 0, 0, 0)";
          let node: Element | null = el;
          while (node) {
            background = getComputedStyle(node).backgroundColor;
            if (background !== "transparent" && !background.endsWith(", 0)")) break;
            node = node.parentElement;
          }
          const ink = luminance(rgb(getComputedStyle(el).color));
          const surface = luminance(rgb(background));
          return (Math.max(ink, surface) + .05) / (Math.min(ink, surface) + .05);
        });
        expect(contrast, `${colorScheme} ${size}: action text contrast`).toBeGreaterThanOrEqual(4.5);
        if (format === "image") {
          await mat.getByRole("button", { name: "Zoom in", exact: true }).click();
          await expect(mat.locator("[data-zoom-level]")).toHaveText("150%");
          await expect(preview).not.toHaveAttribute("style", /filter/);
        }
        if (process.env.DOCUMENT_PREVIEW_SCREENSHOT_DIR) {
          await download.scrollIntoViewIfNeeded();
          await mkdir(process.env.DOCUMENT_PREVIEW_SCREENSHOT_DIR, { recursive: true });
          await page.screenshot({ path: join(process.env.DOCUMENT_PREVIEW_SCREENSHOT_DIR, `${format}-${colorScheme}-${size}.png`) });
        }
      }
    }
    const original = await page.request.get(`/api/document/${document.id}`);
    expect(original.ok()).toBeTruthy();
    expect(await original.body()).toEqual(bytes);
  });
}
