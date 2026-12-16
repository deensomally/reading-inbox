import { openUpdatedInbox } from "./journey.ts";
import { setReadingDepths } from "../reading/depths.ts";
import { expect, type Page } from "@playwright/test";
import { addFeed, manage, pairPage } from "../owner/journey.ts";
import { rss } from "../feeds/publisher.ts";
import type { subscriptionUpgradePreview } from "./preview.ts";

export async function verifySummaryUpgrade(
  page: Page,
  site: Awaited<ReturnType<typeof subscriptionUpgradePreview>>,
) {
  site.publisher.routes.set("/journal", {
    body: rss(
      "<item><guid>report</guid><title>Canal survey</title><link>/canal</link><content:encoded><![CDATA[<p>The canal reopened after the spring survey.</p><p>Engineers recorded four successful crossings.</p><p>However, high water may interrupt the first week.</p>]]></content:encoded></item>",
    ),
  });
  const requests: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith("/summary"))
      requests.push(r.postDataJSON().depth);
  });
  await pairPage(page, site);
  await addFeed(page, site.testSource, "Field reports");
  await page
    .getByRole("link", { name: "Read original of Canal survey" })
    .click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: "Back to list" }).click();
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  const source = new URL("/canal", site.testSource).href;
  const legacyRevision = site.pageEvidence(source)?.revision;
  expect(legacyRevision).toBeTruthy();
  await page.goto("about:blank");
  await site.publishCurrent(true);
  // The upgrade schedules a publisher refresh. Warm all three depths on its
  // committed revision so the offline check exercises that same edition.
  await expect
    .poll(() => {
      const revision = site.pageEvidence(source)?.revision;
      return Boolean(revision && revision !== legacyRevision);
    })
    .toBe(true);
  await openUpdatedInbox(page, site.url);
  const dialog = await manage(page);
  await dialog.getByRole("button", { name: "Check for deliveries" }).click();
  await dialog.getByRole("button", { name: "Close dialog" }).click();
  await setReadingDepths(page);
  await page.getByRole("button", { name: "Actions for Canal survey" }).click();
  await page
    .getByRole("link", { name: "Read original of Canal survey" })
    .click();
  await expect(page.locator(".original-body")).toContainText(
    "four successful crossings",
  );
  await expect(
    page.getByRole("button", { name: "Saved", exact: true }),
  ).toBeVisible();
  expect(requests).toEqual([]);
  await page.getByRole("button", { name: "1 Essence", exact: true }).click();
  const summary = page.locator(".summary-text > p");
  await expect(summary).toHaveText([
    "The canal reopened after the spring survey, but high water may interrupt the first week.",
  ]);
  await page.getByRole("button", { name: "More detail" }).click();
  await expect(summary).toContainText("high water may interrupt");
  await page.getByRole("button", { name: "More detail" }).click();
  await expect(summary).toHaveCount(3);
  await page.getByText("Supporting passages", { exact: true }).click();
  await expect(page.getByText("Passage 3", { exact: true })).toBeVisible();
  // Inbox delivery may already have cached Essence without a reader request.
  expect(
    requests.filter((depth) => depth === "essence").length,
  ).toBeLessThanOrEqual(1);
  expect(requests).toContain("brief");
  expect(requests).toContain("understanding");
  await page.context().setOffline(true);
  try {
    await page.reload();
    await expect(summary).toHaveCount(3);
    await page.getByRole("button", { name: "1 Essence", exact: true }).click();
    await expect(summary).toHaveText([
      "The canal reopened after the spring survey, but high water may interrupt the first week.",
    ]);
  } finally {
    await page.context().setOffline(false);
  }
  await page.getByRole("button", { name: "Back to list" }).click();
  const options = await manage(page);
  await options.getByText("AI summary settings", { exact: true }).click();
  await options.getByLabel("Enable new summaries").uncheck();
  await options.getByRole("button", { name: "Save summary settings" }).click();
  await expect(options.getByText("Summary settings saved.")).toBeVisible();
  await options.getByRole("button", { name: "Close dialog" }).click();
}

export async function verifyInboxUpgrade(
  page: Page,
  site: Awaited<ReturnType<typeof subscriptionUpgradePreview>>,
) {
  site.publisher.routes.set("/journal", {
    body: rss(
      "<item><guid>bridge</guid><title>Bridge survey</title><description>Engineers surveyed the river bridge this morning. The team documented three repairs.</description></item>",
    ),
  });
  await pairPage(page, site);
  await addFeed(page, site.testSource, "Field reports");
  await page.locator(".row-link").click();
  await expect(
    page
      .getByRole("region", { name: "Essence", exact: true })
      .locator(".summary-text"),
  ).toContainText("Engineers surveyed");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  const cache = () =>
    site.catalog().db.prepare("SELECT * FROM ai_cache ORDER BY key").all();
  const before = cache();
  expect(before).toHaveLength(1);
  await site.publishCurrent();
  await openUpdatedInbox(page, site.url);
  await expect(page.locator(".inbox-essence")).toContainText(
    "Engineers surveyed",
  );
  expect(cache()).toEqual(before);
  await expect(page.locator(".row-link")).toHaveAttribute("href", /\/brief$/);
  await page.locator(".row-link").click();
  await expect(
    page
      .getByRole("region", { name: "Brief", exact: true })
      .locator(".summary-text"),
  ).toContainText("three repairs");
  await expect(
    page.getByRole("button", { name: "Saved", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Back to list" }).click();
  await page.context().setOffline(true);
  try {
    await page.reload();
    await expect(page.locator(".inbox-essence")).toContainText(
      "Engineers surveyed",
    );
    await page.locator(".row-link").click();
    await expect(
      page
        .getByRole("region", { name: "Brief", exact: true })
        .locator(".summary-text"),
    ).toContainText("three repairs");
  } finally {
    await page.context().setOffline(false);
  }
}
