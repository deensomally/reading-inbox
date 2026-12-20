import { setReadingDepths } from "../reading/depths.ts";
import { test, expect } from "@playwright/test";
import { verifySummaryUpgrade, verifyInboxUpgrade } from "../upgrade/summaries";
import { subscriptionUpgradePreview } from "../upgrade/preview";
import { ownerPreview } from "../owner/preview";
import { addFeed, manage, pairPage } from "../owner/journey";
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
    site.publisher.routes.set("/journal", { body: rss("") });
    const edition = rss(
      "<item><guid>excerpt</guid><link>https://publisher.example.org/tide</link><title>Tide report</title><description>The evening tide is forecast to arrive late. The harbour recorded two tide readings; both were near midnight.</description></item>",
    );
    const calls: string[] = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/summary")) calls.push(r.postDataJSON().depth);
    });
    await pairPage(page, site);
    await setReadingDepths(page);
    await addFeed(page, site.testSource, "Field reports");
    await site.deliverJournal(edition);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(page.locator(".row-link")).toContainText("Tide report");
    await expect(page.locator(".inbox-essence")).toContainText(
      "The evening tide is forecast to arrive late.",
    );
    await expect(page.locator(".inbox-essence")).toContainText("Excerpt");
    expect(calls).toEqual([]);
    await page.locator(".row-link").click();
    await expect(page.locator(".summary-text > p")).toHaveText([
      "The evening tide is forecast to arrive late. The harbour recorded two tide readings; both were near midnight.",
    ]);
    await expect(
      page.getByText("Summary of the available excerpt."),
    ).toBeVisible();
    expect(new Set(calls)).toEqual(new Set(["brief"]));
    // The excerpt supports Understanding. A temporary provider failure
    // must keep the attributed fallback and the action to retry.
    await page.route("**/api/articles/*/summary", (route) =>
      route.fulfill({
        status: 503,
        json: {
          error: "provider_unavailable",
          message: "Temporarily unavailable.",
        },
      }),
    );
    await page
      .getByRole("button", { name: "Understanding", exact: true })
      .click();
    await expect(
      page.getByText("Summary unavailable", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("From the original · Verbatim passage"),
    ).toBeVisible();
    await expect(page.locator(".verbatim blockquote")).toHaveText(
      "The evening tide is forecast to arrive late. The harbour recorded two tide readings; both were near midnight.",
    );
    await expect(page.locator(".verbatim a")).toHaveAttribute(
      "href",
      "https://publisher.example.org/tide",
    );
    await expect(page.locator(".edition-label")).toHaveText(
      "Publisher excerpt",
    );
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
    await expect(page.locator(".summary-text")).toHaveCount(0);
    await page.context().setOffline(true);
    await page
      .getByRole("button", { name: "Read original", exact: true })
      .click();
    await expect(page.locator(".original-body")).toContainText("evening tide");
    await page
      .getByRole("button", { name: "Understanding", exact: true })
      .click();
    await expect(page.locator(".verbatim blockquote")).toContainText(
      "The harbour recorded two tide readings; both were near midnight.",
    );
    await expect(page.locator(".edition-label")).toHaveText(
      "Publisher excerpt",
    );
  } finally {
    await site.close();
  }
});

test("reserves permitted attributed passages for the reader while new summaries are disabled", async ({
  page,
}) => {
  const site = await ownerPreview();
  try {
    const quote =
      "The ferry returned after a month away. However, evening crossings remain suspended.";
    site.publisher.routes.set("/journal", {
      body: rss(
        "<item><guid>return</guid><link>https://publisher.example.org/ferry</link><title>Ferry notice</title><description>" +
          quote +
          "</description></item>",
      ),
    });
    await pairPage(page, site);
    const settings = await manage(page);
    await settings.getByText("AI summary settings", { exact: true }).click();
    await settings.getByLabel("Enable new summaries").uncheck();
    await settings
      .getByRole("button", { name: "Save summary settings" })
      .click();
    await expect(settings.getByText("Summary settings saved.")).toBeVisible();
    await settings.getByRole("button", { name: "Close dialog" }).click();
    await addFeed(page, site.testSource, "Field reports");
    const row = page.locator(".row-link").filter({ hasText: "Ferry notice" });
    await expect(row).not.toContainText("Verbatim passage");
    await expect(row).not.toContainText(quote);
    await expect(row).not.toContainText("Essence");
    await row.click();
    await expect(page.locator(".verbatim")).toContainText("Verbatim passage");
    await expect(page.locator(".verbatim")).toContainText("Field reports");
    await expect(page.locator(".verbatim blockquote")).toHaveText(quote);
    await expect(page.locator(".edition-label")).toHaveText(
      "Publisher excerpt",
    );
    await page.getByRole("button", { name: "Back to list" }).click();
    await page
      .getByRole("button", { name: "Actions for Ferry notice" })
      .click();
    await page
      .getByRole("link", { name: "Read original of Ferry notice" })
      .click();
    await expect(page.locator(".original-body")).toHaveText(quote);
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
    await setReadingDepths(page);
    for (const pass of ["first-open", "cached"]) {
      const times: Record<string, number[]> = {};
      for (const id of ids) {
        await page
          .getByRole("button", { name: "Actions for Survey number " + id + "" })
          .click();
        await page
          .getByRole("link", {
            name: "Read original of Survey number " + id,
            exact: true,
          })
          .click();
        for (const depth of ["Essence", "Brief", "Understanding"]) {
          const button = page.getByRole("button", {
            name: depth,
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
