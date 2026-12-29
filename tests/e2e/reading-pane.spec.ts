import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { readingPreview } from "../reading/fixture.ts";
import { pairPage } from "../owner/journey.ts";

test("Original opens beside a usable inbox, switches in place and closes in one step", async ({
  page,
}) => {
  test.slow();
  await page.setViewportSize({ width: 1366, height: 700 });
  const site = await readingPreview();
  const requested: string[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/summary") && !r.postDataJSON().cachedOnly)
      requested.push(r.url());
  });
  try {
    await pairPage(page, site, "default");
    const entries = page.locator(".feed-entry");
    const selected = page.locator('.row-link[aria-current="true"]');
    const list = page.locator(".list-scroll");
    const desk = page.getByRole("region", { name: "Reading desk" });
    const original = async (i: number) => {
      await entries.nth(i).locator(".entry-actions").click();
      await page.getByRole("link", { name: /Read original of/ }).press("Enter");
    };
    await expect(page.locator(".entry-original")).toHaveCount(0);
    await expect(entries).toHaveCount(8);
    await expect(desk).toHaveCount(0);
    await original(0);
    await expect(desk.locator(".original-body")).toContainText("count swifts");
    await expect(selected).toContainText("uncovers a river");
    await expect(desk.locator("h1")).toBeFocused();
    await expect(list).toBeInViewport();
    expect((await list.boundingBox())!.width).toBeLessThanOrEqual(
      (await desk.boundingBox())!.x,
    );
    const top = await list.evaluate((el) => el.scrollTop);
    const paper = desk.locator(".paper-scroll");
    await paper.evaluate((el) => {
      el.scrollTop = 180;
    });
    await expect
      .poll(() => paper.evaluate((el) => el.scrollTop))
      .toBeGreaterThan(0);
    expect(await list.evaluate((el) => el.scrollTop)).toBe(top);
    await original(1);
    await expect(selected).toContainText("same book");
    await expect(desk.locator("h1")).toHaveText(
      "The case for reading the same book twice",
    );
    await expect(desk.locator(".original-body")).toBeVisible();
    expect(await paper.evaluate((el) => el.scrollTop)).toBe(0);
    expect(requested).toEqual([]);
    const scan = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(
      scan.violations.map((v) => [v.id, v.nodes.map((n) => n.target)]),
    ).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(desk).toHaveCount(0);
    await expect(entries.nth(1).locator(".row-link")).toBeFocused();
    await expect(page).toHaveURL(/subscriptions\/inbox$/);
    await entries.first().locator(".row-link").click();
    await expect(desk.locator(".summary-text")).toContainText("Lark");
    await desk.getByRole("button", { name: "Original", exact: true }).click();
    await expect(desk.locator(".original-body")).toContainText("count swifts");
    await page.goBack();
    await expect(desk).toHaveCount(0);
  } finally {
    await site.close();
  }
});

test("search, an excerpt, offline reload and a phone resize preserve the reading context", async ({
  page,
  context,
}) => {
  test.slow();
  const site = await readingPreview();
  try {
    await page.setViewportSize({ width: 1000, height: 760 });
    await pairPage(page, site);
    await expect(page.locator(".feed-entry")).toHaveCount(10);
    await page.getByRole("button", { name: "Search and filter" }).click();
    const search = page.getByRole("searchbox");
    await search.fill("sleep");
    await expect(page.locator(".feed-entry")).toHaveCount(1);
    await page.locator(".entry-actions").click();
    await page.getByRole("link", { name: /Read original of/ }).click();
    await expect(page.locator(".paper h1")).toContainText("sleep");
    await expect(page.locator(".paper")).toContainText(/excerpt|preview/i);
    await expect(search).toHaveValue("sleep");
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await context.setOffline(true);
    await page.reload();
    await expect(page.locator(".paper h1")).toContainText("sleep");
    await expect(search).toHaveValue("sleep");
    await page.setViewportSize({ width: 412, height: 915 });
    await expect(page.locator(".feed-screen")).toHaveCount(0);
    await expect(page.locator(".original-body")).toBeVisible();
    await page.getByRole("button", { name: "Back to list" }).click();
    await expect(search).toHaveValue("sleep");
    await expect(page.locator(".entry-original")).toHaveCount(0);
    await expect(page.locator(".row-link")).toBeFocused();
  } finally {
    await context.setOffline(false);
    await site.close();
  }
});

test("a cached page reconnects when local startup finishes without a refresh", async ({
  page,
}) => {
  const site = await readingPreview();
  try {
    await pairPage(page, site);
    await expect(page.locator(".feed-entry")).toHaveCount(10);
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await site.stop();
    await page.reload();
    await expect(page.locator(".feed-entry")).toHaveCount(10);
    const synced = page.waitForResponse(
      (r) => r.url().endsWith("/api/subscriptions") && r.ok(),
      { timeout: 12000 },
    );
    await site.start();
    await synced;
    await expect(page.locator(".feed-entry")).toHaveCount(10);
  } finally {
    await site.close();
  }
});
