import { test, expect } from "@playwright/test";
import { verifySummaryUpgrade, verifyInboxUpgrade } from "../upgrade/summaries";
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
test("prepares an excerpt Essence in the inbox and opens Brief without preparing Understanding", async ({
  page,
}) => {
  const site = await ownerPreview();
  try {
    site.publisher.routes.set("/journal", {
      body: rss(
        "<item><guid>excerpt</guid><title>Tide report</title><description>The evening tide is forecast to arrive late. The harbour recorded two tide readings.</description></item>",
      ),
    });
    const calls: string[] = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/summary")) calls.push(r.postDataJSON().depth);
    });
    await pairPage(page, site);
    await addFeed(page, site.testSource, "Field reports");
    await expect(page.locator(".row-link")).toContainText("Tide report");
    await expect(page.locator(".inbox-essence")).toContainText(
      "The evening tide is forecast to arrive late.",
    );
    await expect(page.locator(".inbox-essence")).toContainText("Excerpt");
    expect(calls).toEqual([]);
    await page.locator(".row-link").click();
    await expect(page.locator(".summary-text > p")).toHaveText([
      "The evening tide is forecast to arrive late. The harbour recorded two tide readings.",
    ]);
    await expect(
      page.getByText("Summary of the available excerpt."),
    ).toBeVisible();
    expect(new Set(calls)).toEqual(new Set(["brief"]));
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

test("measures first and cached reading-depth opens on the paired local service", async ({
  page,
}, info) => {
  const site = await ownerPreview();
  try {
    // Brief and Understanding are new on the first pass. The queue may have already prepared Essence.
    const ids = Array.from({ length: 5 }, (_, i) => i + 1);
    site.publisher.routes.set("/journal", {
      body: rss(
        ids
          .map(
            (i) =>
              `<item><guid>study-${i}</guid><title>Survey number ${i}</title><content:encoded><![CDATA[<p>The local survey examined ${i} bridge crossings.</p><p>Engineers recorded the number of vehicles that crossed each morning.</p><p>However, the sample may undercount pedestrians.</p>]]></content:encoded></item>`,
          )
          .join(""),
      ),
    });
    await pairPage(page, site);
    await addFeed(page, site.testSource, "Field reports");
    for (const pass of ["first-open", "cached"]) {
      const times: Record<string, number[]> = {};
      for (const id of ids) {
        await page
          .getByRole("link", {
            name: "Read original of Survey number " + id,
            exact: true,
          })
          .click();
        for (const [index, depth] of [
          "Essence",
          "Brief",
          "Understanding",
        ].entries()) {
          const button = page.getByRole("button", {
            name: index + 1 + " " + depth,
            exact: true,
          });
          const start = performance.now();
          await button.click();
          await page
            .getByRole("region", { name: depth, exact: true })
            .locator(".summary-text > p")
            .first()
            .waitFor();
          (times[depth] ??= []).push(Math.round(performance.now() - start));
        }
        await page.getByRole("button", { name: "Back to list" }).click();
      }
      const stats = Object.fromEntries(
        Object.entries(times).map(([depth, ms]) => {
          ms.sort((a, b) => a - b);
          return [depth, { p50: ms[2], p95: ms[4] }];
        }),
      );
      console.log(
        "SUMMARY_TIMING",
        JSON.stringify({
          project: info.project.name,
          pass,
          samplesPerDepth: ids.length,
          milliseconds: stats,
        }),
      );
    }
  } finally {
    await site.close();
  }
});

test("upgrades a Milestone 8 library to offline inbox Essences and Brief on tap", async ({
  page,
}) => {
  test.setTimeout(120000);
  const site = await subscriptionUpgradePreview("milestone8");
  try {
    await verifyInboxUpgrade(page, site);
  } finally {
    await site.close();
  }
});
