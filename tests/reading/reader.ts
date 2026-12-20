import { expect, type Page, type Request } from "@playwright/test";
import { pairPage } from "../owner/journey.ts";
import { readingPreview } from "./fixture.ts";
import { rss } from "../feeds/publisher.ts";

// Fictional feed-only entries alongside the accepted readings in the paired
// preview. The real parser and delivery path determine what can be read.
export async function readerPreview(directory = "dist") {
  const site = await readingPreview(directory);
  try {
    const items = [
      ["The West Pier", "Read more about the west pier"],
      ["Before the storm", "Why did one timber pier survive the storm?"],
      ["A walk at low tide", "We took the old path because…"],
      ["Pier plans", ""],
      ["Harbour notes", "The pier will reopen on Saturday."],
      [
        "Flood defences",
        "The harbour recorded two storms. No repairs were needed.",
      ],
      [
        "The harbour ledger",
        "The harbour recorded two storms. Subscribe to read more.",
      ],
      [
        "Harbour archive",
        "No AI processing. The harbour archive reopens on Tuesday.",
      ],
    ]
      .map(
        ([title, text], i) =>
          `<item><guid>harbour-${i}</guid><title>${title}</title><link>https://fictional-pier.substack.com/p/harbour-${i}</link><author>Rowan Dale</author><pubDate>17 Dec 2026 16:00:00 GMT</pubDate>${text ? "<description>" + text + "</description>" : ""}</item>`,
      )
      .join("");
    site.publisher.routes.set("/journal", {
      body: rss(items).replace("Field reports", "The Tidal Almanac"),
    });
    await site.backend().poller.subscribe("local", site.testSource);
    return site;
  } catch (e) {
    await site.close();
    throw e;
  }
}

// Reuse on Android Chrome as well as in the emulated and desktop suites.
export async function checkPublisherPreview(
  page: Page,
  touch: boolean,
  forward?: (port: number, enable: boolean) => void,
) {
  const site = await readerPreview();
  const requests: { cachedOnly?: boolean }[] = [];
  const observe = (r: Request) => {
    if (r.url().endsWith("/summary")) requests.push(r.postDataJSON());
  };
  page.on("request", observe);
  try {
    forward?.(site.port, true);
    await pairPage(page, site);
    const row = page.locator(".row-link").filter({ hasText: "The West Pier" });
    const verify = async () => {
      await expect(page).toHaveURL(/\/original$/);
      const paper = page.locator(".paper");
      await expect(paper.locator(".original-body")).toHaveText(
        "Read more about the west pier",
      );
      await expect(paper.locator(".source-note")).toHaveCount(1);
      await expect(paper).not.toContainText(
        /recommend|short account|summary unavailable|more detail|excerpt only|publisher-supplied preview/i,
      );
      await expect(paper.locator("nav,.notice,.summary-text")).toHaveCount(0);
      const handoff = paper.getByRole("link", {
        name: "Open on publisher site",
      });
      await expect(handoff).toHaveAttribute(
        "href",
        "https://fictional-pier.substack.com/p/harbour-0",
      );
      await expect(handoff).toHaveClass(/primary/);
      await expect(handoff).toHaveAttribute("rel", "noreferrer");
      await expect(
        paper.getByRole("button", { name: "Copy excerpt" }),
      ).toBeVisible();
      await expect(
        paper.getByRole("button", { name: "Copy summary" }),
      ).toHaveCount(0);
    };
    await row.evaluate((el) => el.scrollIntoView({ block: "center" }));
    if (touch) await row.tap();
    else await row.press("Enter");
    await verify();
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await page.context().setOffline(true);
    await page.reload();
    await verify();
    await page.getByRole("button", { name: "Back to list" }).click();
    await expect(row).toBeVisible();
    expect(requests.filter((r) => !r.cachedOnly)).toEqual([]);
    expect(site.catalog().db.prepare("SELECT * FROM ai_usage").all()).toEqual(
      [],
    );
  } finally {
    page.off("request", observe);
    await page.context().setOffline(false);
    forward?.(site.port, false);
    await site.close();
  }
}
