import { chromium, expect } from "@playwright/test";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
const browser = await chromium.launch();
try {
  const path = resolve(
    process.argv[2] ?? "playwright-report/Reading-Box-1.0.html",
  );
  const page = await browser.newPage({
    viewport: { width: 412, height: 915 },
    hasTouch: true,
    isMobile: true,
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text().slice(0, 200));
  });
  page.on("request", (request) => {
    if (/^https?:/.test(request.url()))
      errors.push("Unexpected network access.");
  });
  const press = (name: string) =>
    page.getByRole("button", { name, exact: true }).tap();
  await page.context().setOffline(true);
  await page.goto(pathToFileURL(path).href);
  await page.evaluate(() => document.fonts.ready);
  expect(errors).toEqual([]);
  await expect(page.locator(".inbox-essence")).toHaveCount(8);
  if (process.argv[3])
    await page.screenshot({ path: resolve(process.argv[3], "sample.png") });
  await press("All articles");
  await expect(page.locator(".feed-entry")).toHaveCount(13);
  await press("Prepare Essences");
  const chooser = page.getByRole("dialog", { name: "Prepare Essences" });
  await expect(chooser.getByLabel("Batch size")).toHaveValue("5");
  await press("Close dialog");
  await press("Essences");
  await press("Dark mode");
  await press("Breathing bubble");
  await expect(page.locator(".breath-orb")).toHaveCSS(
    "animation-duration",
    "11s",
  );
  if (process.argv[3])
    await page.screenshot({
      path: resolve(process.argv[3], "sample-dark.png"),
    });
  const picker = page.getByLabel("Waiting experience");
  await picker.selectOption("simple");
  await expect(page.getByRole("dialog")).toContainText("2 of 5 processed");
  await picker.selectOption("quotes");
  const quote = page.locator("blockquote");
  await expect(quote).toBeVisible();
  await press("Pause quotes");
  const original = await quote.innerText();
  await press("Next quote");
  await expect(quote).not.toHaveText(original);
  const next = await quote.innerText();
  await page.locator("figcaption button").tap();
  await expect(page.getByRole("dialog")).toContainText(next);
  await press("Back to reading");
  await page
    .getByRole("button", { name: "View preparation progress" })
    .first()
    .tap();
  await press("Cancel remaining work");
  await expect(page.getByRole("dialog")).toContainText("3 cancelled");
  await press("Back to reading");
  await page.setViewportSize({ width: 1280, height: 800 });
  await press("Preview settings");
  await page.getByLabel("Sample stage").selectOption("completed");
  await press("Show this example");
  await expect(page.getByRole("dialog")).toContainText("4 ready");
  await expect(page.getByRole("dialog")).toContainText("1 skipped or withheld");
  await page.keyboard.press("Escape");
  await expect(page.locator(".inbox-essence")).toHaveCount(12);
  expect(errors).toEqual([]);
  console.log(
    "Offline preview passed. Both feeds, all waiting views, themes, original, cancellation and example outcomes. No network requests.",
  );
} finally {
  await browser.close();
}
