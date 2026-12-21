import { expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { localFixture } from "../ai/qwen-fixture.ts";
import { source } from "../ai/terra-fixture.ts";
import { example, rss } from "../feeds/publisher.ts";
import { readingPreview } from "./fixture.ts";
import { ReadingSync } from "../../service/reading-sync.ts";
import { preparationDefaults } from "../../shared/preparation.ts";
import { pairPage } from "../owner/journey.ts";

export async function batchPreview(withReadingHistory = true, paged = false) {
  const model = localFixture();
  const steps = Array.from({ length: 10 }, () => Promise.withResolvers<void>());
  const site = await readingPreview(
    "dist",
    paged ? "paged" : false,
    async (url, init) => {
      const response = await model.transport(url, init);
      if (String(url).endsWith("/chat"))
        await steps[model.calls.length - 1]?.promise;
      return response;
    },
  );
  try {
    const db = site.catalog();
    const ids = db
      .articles("local", 20)
      .items.slice(0, 3)
      .map((a) => a.id);
    const reader = new ReadingSync(db);
    if (withReadingHistory)
      reader.exchange("local", {
        cursor: 0,
        updates: ids.map((articleId, i) => ({
          articleId,
          edit: {
            field: "progress",
            at: Date.now() - 100000 - i * 1000,
            clock: 1,
            op: randomUUID(),
            opened: true,
            publisherOpened: false,
            deepest: "original",
          },
        })),
      });
    site.backend().replica!.preparation!.configure("local", {
      ...preparationDefaults,
      paused: true,
    });
    const items = Array.from(
      { length: 8 },
      (_, i) => `<item><guid>tide-${i}</guid><title>Tide report ${i + 1}</title>
    <link>/tide-${i}</link><pubDate>${new Date(Date.UTC(2026, 11, 1 + i)).toUTCString()}</pubDate>
    <content:encoded><![CDATA[<p>${source.join("</p><p>")}</p>]]></content:encoded></item>`,
    ).join("");
    site.publisher.routes.set("/tides", {
      body: rss(
        items,
        "<copyright>https://creativecommons.org/licenses/by/4.0/</copyright>",
      ).replace("Field reports", "Inlet Almanac"),
    });
    await site
      .backend()
      .poller.subscribe("local", example.replace("/feed", "/tides"));
    return {
      site,
      steps,
      model,
      async close() {
        steps.forEach((s) => s.resolve());
        await site.close();
      },
    };
  } catch (err) {
    await site.close();
    throw err;
  }
}

export async function checkRelease(
  page: Page,
  touch: boolean,
  forward?: (port: number, active: boolean) => void,
) {
  const fixture = await batchPreview();
  const { site, steps, model } = fixture;
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const press = (name: string) =>
    touch ? button(name).tap() : button(name).click();
  const dialog = page.getByRole("dialog");
  const rows = page.locator(".feed-entry");
  const progress = page.getByRole("progressbar", {
    name: "Articles processed",
  });
  const quotes = page.locator(".past-passage blockquote");
  try {
    forward?.(site.port, true);
    await pairPage(page, site, "default");
    await expect(button("Essences")).toHaveAttribute("aria-pressed", "true");
    await expect(rows).toHaveCount(8);
    await expect(page.locator(".inbox-essence")).toHaveCount(8);
    await press("All articles");
    await expect(rows).toHaveCount(18);
    await press("Essences");
    await press("Open menu");
    await press("Publications");
    await page.getByRole("button", { name: /Inlet Almanac/ }).click();
    await expect(
      page.getByRole("heading", { name: "No Essences here yet" }),
    ).toBeVisible();
    const size = page.getByLabel("Batch size");
    await expect(size).toHaveValue("5");
    await expect(size.locator("option")).toHaveText([
      "5 articles",
      "10 articles",
      "20 articles",
    ]);
    await press("Prepare more Essences");
    await expect(dialog).toContainText("Generating Essence", {
      timeout: 15000,
    });
    await expect(dialog).toContainText("5 requested");
    // This feed is empty. No scroll or article opening has saved its scope.
    // Reload while the first edition is still held by the simulated worker.
    await page.reload();
    await expect(page.locator(".feed-context")).toContainText("Inlet Almanac");
    await expect(rows).toHaveCount(0);
    await button("View preparation progress").first().click();
    await expect(dialog).toContainText("Generating Essence");
    await expect(dialog).toContainText("5 requested");
    expect(model.calls).toEqual(["essence"]);
    await expect(progress).toHaveAttribute("value", "0");
    await expect(page.getByLabel("Waiting experience")).toHaveValue("breathe");
    await expect(page.locator(".breath-orb")).toHaveCSS(
      "animation-duration",
      "11s",
    );
    await page.getByLabel("Waiting experience").selectOption("simple");
    await expect(page.locator(".breath-orb")).toHaveCount(0);
    await expect(progress).toBeVisible();
    await page.getByLabel("Waiting experience").selectOption("quotes");
    await expect(quotes).toBeVisible();
    const original = await quotes.innerText();
    expect(original.length).toBeGreaterThan(80);
    await press("Pause quotes");
    await press("Next quote");
    await expect(quotes).not.toHaveText(original);
    const quote = await quotes.innerText();
    const attribution = await page
      .locator(".past-passage figcaption button")
      .innerText();
    await page.locator(".past-passage figcaption button").click();
    await expect(page.locator(".original-body")).toContainText(quote);
    await expect(
      page.getByRole("heading", { name: attribution.trim() }),
    ).toBeVisible();
    await press("Back to list");
    await expect(button("View preparation progress").first()).toBeVisible();
    await expect(page.locator(".feed-context")).toContainText("Inlet Almanac");
    await page.reload();
    await expect(page.locator(".feed-context")).toContainText("Inlet Almanac");
    await button("View preparation progress").first().click();
    await expect(page.getByLabel("Waiting experience")).toHaveValue("quotes");
    // Reopening the second source promoted it to the most recent reading.
    await expect(quotes).toHaveText(quote);
    steps[0].resolve();
    await expect(dialog).toContainText("Checking against the source", {
      timeout: 15000,
    });
    await expect(progress).toHaveAttribute("value", "0");
    await expect(rows).toHaveCount(0);
    await press("Back to reading");
    steps[1].resolve();
    await expect(rows).toHaveCount(1, { timeout: 15000 });
    await expect(rows.first()).toContainText("Tide report 8");
    await expect(rows.first().locator(".inbox-essence")).toHaveCount(1);
    await button("View preparation progress").first().click();
    await expect(progress).toHaveAttribute("value", "1");
    await expect(dialog).toContainText("1 ready");
    await press("Cancel remaining work");
    await expect(dialog).toContainText("4 cancelled");
    await press("Back to reading");
    await expect(button("Prepare more Essences")).toBeVisible();
    expect(model.calls.slice(0, 2)).toEqual(["essence", "review"]);
    expect(model.calls.length).toBeLessThanOrEqual(3);
    expect(
      site.backend().replica!.preparation!.manual.status("local"),
    ).toMatchObject({
      automaticPaused: true,
      batch: { ready: 1, processed: 1, cancelled: 4 },
    });
  } finally {
    forward?.(site.port, false);
    await fixture.close();
  }
}
