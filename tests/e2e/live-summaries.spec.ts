import { test, expect } from "@playwright/test";
import { verifySummaryUpgrade } from "../upgrade/summaries";
import { subscriptionUpgradePreview } from "../upgrade/preview";
import { ownerPreview } from "../owner/preview";
import { addFeed, pairPage } from "../owner/journey";
import { rss } from "../feeds/publisher";
test("upgrades the paired Milestone 7B library and prepares each live depth on demand", async ({
  page,
}) => {
  test.setTimeout(120000);
  const site = await subscriptionUpgradePreview("milestone7b");
  try {
    await verifySummaryUpgrade(page, site);
  } finally {
    await site.close();
  }
});
test("prepares only Essence on first headline open and labels the public excerpt", async ({
  page,
}) => {
  const site = await ownerPreview();
  try {
    site.publisher.routes.set("/journal", {
      body: rss(
        "<item><guid>excerpt</guid><title>Tide report</title><description>The evening tide is forecast to arrive late.</description></item>",
      ),
    });
    const calls: string[] = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/summary")) calls.push(r.postDataJSON().depth);
    });
    await pairPage(page, site);
    await addFeed(page, site.testSource, "Field reports");
    await expect(page.locator(".row-link")).toContainText("Tide report");
    expect(calls).toEqual([]);
    await page.locator(".row-link").click();
    await expect(page.locator(".summary-text > p")).toHaveText([
      "The evening tide is forecast to arrive late.",
    ]);
    await expect(
      page.getByText("Summary of the available excerpt."),
    ).toBeVisible();
    expect(new Set(calls)).toEqual(new Set(["essence"]));
    await page
      .getByRole("button", { name: "3 Understanding", exact: true })
      .click();
    await expect(
      page.getByText("Summary unavailable", { exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Read original", exact: true })
      .click();
    await expect(page.locator(".original-body")).toContainText("evening tide");
  } finally {
    await site.close();
  }
});
