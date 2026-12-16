import { setReadingDepths } from "./depths.ts";
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { readingPreview } from "./fixture.ts";

const output = process.argv[2] ?? "test-results/reading-first";
const previous = process.argv[3];
mkdirSync(output, { recursive: true });
const browser = await chromium.launch();
try {
  for (const directory of [previous, "dist"]) {
    if (!directory) continue;
    const baseline = directory === previous;
    const site = await readingPreview(directory);
    try {
      const page = await browser.newPage({
        viewport: { width: 412, height: 915 },
        deviceScaleFactor: 1,
        hasTouch: true,
        colorScheme: "dark",
      });
      page.setDefaultTimeout(8000);
      page.on("pageerror", (e) => console.error(e.message));
      const snap = async (name: string) => {
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({
          path: join(output, name + ".png"),
          animations: "disabled",
        });
      };
      const button = (name: string) =>
        page.getByRole("button", { name, exact: true });
      const close = () => button("Close dialog").click();
      const menu = () => button("Open menu").click();
      await page.goto(site.url + "/#/subscriptions/inbox");
      await button("Connect browser").click();
      await page.getByLabel("One-time pairing code").fill(await site.code());
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "Connect browser" })
        .click();
      await page
        .locator(".inbox-essence")
        .filter({ hasText: "Opening a buried stretch" })
        .waitFor();
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      await page.evaluate(() => document.fonts.ready);
      const label = baseline ? "before" : "after";
      await snap(label + "-dark");
      await page.setViewportSize({ width: 465, height: 1037 });
      await snap(label + "-wide-phone");
      if (baseline) {
        await page
          .locator(".row-link")
          .filter({ hasText: "last night train" })
          .evaluate((el) => el.scrollIntoView({ block: "center" }));
        await page
          .getByText(/Photograph by the Northbound/)
          .first()
          .waitFor();
        await snap("before-caption");
        await page.locator(".list-scroll").evaluate((el) => {
          el.scrollTop = 0;
        });
      }
      await page.setViewportSize({ width: 412, height: 915 });
      await page.emulateMedia({ colorScheme: "light" });
      await snap(label + "-light");
      for (const [kind, width, height] of [
        ["laptop", 1366, 768],
        ["desktop", 1920, 1080],
      ] as const) {
        await page.setViewportSize({ width, height });
        await snap(label + "-" + kind);
      }
      await page.setViewportSize({ width: 412, height: 915 });
      if (!baseline) {
        await page.emulateMedia({ colorScheme: "dark" });
        await page.locator(".list-scroll").evaluate((el) => {
          el.scrollTop = 390;
        });
        await page.locator(".feed-screen[data-away]").waitFor();
        await snap("scroll");
        await page.locator(".list-scroll").evaluate((el) => {
          el.scrollTop = 0;
        });
        await menu();
        await snap("drawer");
        await button("Essence preparation").click();
        await button("Pause preparation").waitFor();
        await snap("preparation");
        await page.getByLabel("Prepare older articles as I read").check();
        await button("Save preparation").scrollIntoViewIfNeeded();
        await snap("preparation-options");
        await close();
        await button("Search and filter").click();
        await page.getByRole("searchbox").fill("river");
        await page.locator(".row-link").nth(1).waitFor({ state: "detached" });
        await snap("search");
        await button("Filter and sort articles").click();
        await snap("filters");
        await close();
        await button("Clear all filters").click();
        await button("Close search").click();
        await page.locator(".entry-actions").first().click();
        await snap("article-actions");
        await close();
        await page.locator(".row-link").first().click();
        await page.locator(".summary-text p").first().waitFor();
        await snap("article");
        await button("Back to list").click();
        await menu();
        await button("Application settings").click();
        await snap("application-settings");
        await close();
        for (const [brief, understanding, label] of [
          [false, false, "essence-original"],
          [false, true, "independent-understanding"],
          [true, true, "full-depths"],
        ] as const) {
          await setReadingDepths(page, brief, understanding);
          await page.locator(".row-link").first().click();
          await page.locator(".summary-text p").first().waitFor();
          if (understanding) {
            await button("More detail").click();
            await page
              .getByRole("region", { name: "Understanding", exact: true })
              .locator(".summary-text p")
              .first()
              .waitFor();
          }
          await snap(label);
          await button("Back to list").click();
        }
        await setReadingDepths(page, true, false);
        await page.emulateMedia({ colorScheme: "light" });
        await menu();
        await button("Application settings").click();
        await snap("depths-light");
        await close();
      }
      if (!baseline) {
        await page.setViewportSize({ width: 360, height: 760 });
        await page.addStyleTag({ content: ":root{font-size:150%}" });
        await snap("large-text");
        await page.addStyleTag({ content: ":root{font-size:200%}" });
        await snap("double-text");
      }
      await page.close();
    } finally {
      await site.close();
    }
  }
} finally {
  await browser.close();
}
