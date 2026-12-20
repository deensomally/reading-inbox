import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { readerPreview } from "./reader.ts";
import { pairPage } from "../owner/journey.ts";
import { setReadingDepths } from "./depths.ts";

const [
  ,
  ,
  directory = "dist",
  output = "test-results/reader",
  label = "after",
] = process.argv;
mkdirSync(output, { recursive: true });
const site = await readerPreview(directory);
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 430, height: 867 },
    deviceScaleFactor: 1.6,
    isMobile: true,
    hasTouch: true,
    colorScheme: "dark",
  });
  page.setDefaultTimeout(8000);
  await pairPage(page, site);
  await page.locator(".inbox-essence").first().waitFor();
  const open = async (title: string) => {
    const row = page.locator(".row-link").filter({ hasText: title });
    await row.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await row.tap();
    await page.locator(".article-heading").filter({ hasText: title }).waitFor();
  };
  const back = async () => {
    await page.getByRole("button", { name: "Back to list" }).tap();
    await page.locator(".list-scroll").evaluate((el) => {
      el.scrollTop = 0;
    });
    await page.locator(".feed-screen[data-away]").waitFor({ state: "hidden" });
  };
  const capture = async (name: string) => {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({
      path: join(output, label + "-" + name + ".png"),
      animations: "disabled",
    });
  };
  await open("The West Pier");
  await page
    .locator(".original-body, .notice strong")
    .filter({ hasText: /west pier|Summary unavailable/i })
    .first()
    .waitFor();
  await capture("preview");
  await back();
  await setReadingDepths(page, false, false);
  await open("Mapping the sea");
  await page.locator(".summary-text").waitFor();
  await capture("essence");
  await back();
  await setReadingDepths(page, true, false);
  await open("uncovers a river");
  await page.locator(".summary-text").waitFor();
  await capture("brief");
  await page.setViewportSize({ width: 1366, height: 830 });
  await page.emulateMedia({ colorScheme: "light" });
  await capture("desktop");
  await back();
  await setReadingDepths(page);
  await open("uncovers a river");
  await page.locator(".summary-text").waitFor();
  await page.setViewportSize({ width: 320, height: 720 });
  await page.addStyleTag({ content: ":root{font-size:200%}" });
  await page.locator(".depth-nav").scrollIntoViewIfNeeded();
  await capture("large");
} finally {
  await browser.close();
  await site.close();
}
